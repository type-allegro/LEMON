// Helpers for operate.e2e.mjs: the real window, the real host, a person's hands.
// Everything here drives the page with the keyboard and the pointer. The host is read through
// window.lemon.call only to assert what it stored. app.mjs is used as it is.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import electronPath from "electron";
import { _electron } from "playwright";
import {
  connected,
  dispose,
  findProcesses,
  hostBinary,
  makeBox,
  repoRoot,
  result,
  sandboxUnavailable,
  waitFor,
  within,
} from "../app.mjs";

export { delay, dispose, makeBox, result, waitFor, within };
export const shots = join(repoRoot, ".lemon-dev", "shots");

/** Launch the app on a box like app.mjs does, with Chromium switches and a probe for page errors. */
export async function launchApp(box, { args = [], env = {}, size } = {}) {
  const off = sandboxUnavailable();
  const linux = process.platform === "linux";
  const base = { ...process.env };
  for (const name of ["WAYLAND_DISPLAY", "ELECTRON_RUN_AS_NODE", "LEMON_OS_SANDBOX"])
    delete base[name];
  delete base.LEMON_DATA_DIR;
  delete base.LEMON_HOST_BIN;
  const app = await _electron.launch({
    executablePath: electronPath,
    args: [
      ...(off ? ["--no-sandbox"] : []),
      ...(linux ? ["--ozone-platform=x11"] : []),
      ...args,
      repoRoot,
    ],
    cwd: repoRoot,
    chromiumSandbox: !off,
    timeout: 30000,
    artifactsDir: box.artifacts,
    env: {
      ...base,
      HOME: box.home,
      XDG_CONFIG_HOME: join(box.home, ".config"),
      XDG_CACHE_HOME: join(box.home, ".cache"),
      XDG_DATA_HOME: join(box.home, ".local", "share"),
      TMPDIR: box.tmp,
      ...(linux ? { ELECTRON_OZONE_PLATFORM_HINT: "x11" } : {}),
      ...(off ? { LEMON_OS_SANDBOX: "off" } : {}),
      LEMON_DATA_DIR: box.data,
      LEMON_HOST_BIN: hostBinary,
      ...env,
    },
  });
  const child = app.process();
  box.apps.set(app, child);
  child.once("exit", () => box.apps.delete(app));
  const problems = [];
  let page;
  try {
    page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    page.on("console", (message) => {
      if (message.type() === "error") problems.push("console error: " + message.text());
    });
    page.on("pageerror", (error) => problems.push("page error: " + error.message));
    await connected(page);
  } catch (error) {
    await quit(app, child, box);
    throw error;
  }
  const run = {
    app,
    page,
    box,
    problems,
    close: () => quit(app, child, box),
    /** A console error or a page error fails the test. */
    assertClean(when = "the test") {
      assert.deepEqual(problems, [], "console or page errors during " + when);
    },
  };
  if (size) await resize(run, size[0], size[1]);
  return run;
}

async function quit(app, child, box) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once("exit", done));
  const closing = app.close().catch(() => {});
  try {
    await within(Promise.all([closing, gone]), 20000, "the app to quit");
  } catch {
    box.killed = "the app did not quit within 20 s and was ended, its host was not";
    endTree(child);
    await gone;
  }
}

/**
 * Ends the app and everything it started. On Windows `child` is the cmd.exe that Playwright starts
 * the app with: ending it alone leaves the app and its helpers running.
 */
function endTree(child) {
  if (process.platform !== "win32") {
    child.kill("SIGKILL");
    return;
  }
  spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true,
  });
}

/** Run a body against a fresh app on a fresh data folder. Errors on the page fail the test. */
export async function session(body, options) {
  const box = makeBox();
  let run;
  try {
    run = await launchApp(box, options);
    const out = await body(run);
    run.assertClean();
    await run.close();
    await noneLeft(box);
    return out;
  } finally {
    if (run) await run.close();
    await dispose(box);
  }
}

/** How long a process of the app may outlive its quit. */
const LEFT_MS = 8000;

/**
 * After a normal quit the app and its host are gone. A process is left when a list that was asked
 * for LEFT_MS after the quit still names it. A list of the machine's processes is as old as it took
 * to read (a PowerShell child on Windows, 1 s on an idle desktop and up to 10 s on a busy one), so
 * one from before that says only which processes to wait for.
 */
export async function noneLeft(box) {
  const quitAt = Date.now();
  const looks = [];
  for (;;) {
    const asked = Date.now() - quitAt;
    const left = findProcesses(box.dir);
    looks.push(left.length + " in the list asked for after " + asked + " ms");
    if (left.length === 0) return;
    if (asked >= LEFT_MS) {
      const started = startTimes(left.map((p) => p.pid));
      assert.deepEqual(
        left.map(
          (p) =>
            p.pid +
            " (parent " +
            p.ppid +
            ", started " +
            (started.get(p.pid) ?? "at an unknown time") +
            ") " +
            p.line.slice(0, 400),
        ),
        [],
        "a process is left after quit: " +
          looks.join(", ") +
          "; quit at " +
          new Date(quitAt).toISOString() +
          (box.killed ? "; " + box.killed : ""),
      );
    }
    while (left.some((p) => alive(p.pid)) && Date.now() - quitAt < LEFT_MS) await delay(50);
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** When each process started, for the report of one that is left. */
function startTimes(pids) {
  const [command, args] =
    process.platform === "win32"
      ? [
          "powershell",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-CimInstance Win32_Process -Filter '" +
              pids.map((pid) => "ProcessId=" + pid).join(" or ") +
              "' | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CreationDate.ToUniversalTime().ToString('o') }",
          ],
        ]
      : ["ps", ["-o", "pid=,lstart=", "-p", pids.join(",")]];
  const { stdout } = spawnSync(command, args, { encoding: "utf8", windowsHide: true });
  const found = (stdout ?? "").split(/\r?\n/).map((line) => /^\s*(\d+)\s+(.+)$/.exec(line));
  return new Map(found.filter(Boolean).map((m) => [Number(m[1]), m[2].trim()]));
}

/** Resize the real window through the Electron handle and wait until the page sees it. */
export async function resize(run, width, height) {
  await run.app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [width, height],
  );
  // One pixel of slack: when the scale of the app is forced to another one than the display's,
  // Windows rounds the size of the window to whole device pixels (880 by 560 comes out as 879 by 561).
  let got = [];
  await waitFor(
    async () => {
      got = await run.page.evaluate(() => [innerWidth, innerHeight]);
      return Math.abs(got[0] - width) <= 1 && Math.abs(got[1] - height) <= 1;
    },
    "the window to become " + width + " by " + height,
  ).catch((error) => {
    throw new Error(error.message + " (it is " + got.join(" by ") + ")");
  });
  await delay(300);
}

export async function shot(page, name) {
  mkdirSync(shots, { recursive: true });
  const path = join(shots, name);
  await page.screenshot({ path });
  return path;
}

/** The project the page has open, as the host stores it right now. */
export async function stored(page, project) {
  return result(page, "project.open", { project });
}
export async function revisionOf(page, project) {
  return (await stored(page, project)).blueprint.revision;
}
export async function historyOf(page, project, limit = 50) {
  return (await result(page, "project.history", { project, limit })).changes;
}
export async function projectsOf(page) {
  return (await result(page, "project.list")).projects;
}

/** The window is idle: no write is queued or in flight. */
export async function settled(page) {
  await page.waitForFunction(
    () => document.querySelector(".shell")?.getAttribute("aria-busy") === "false",
    undefined,
    { timeout: 10000 },
  );
  await delay(60);
}

/**
 * Run an action and wait until the host holds exactly `by` more revisions. Returns the new state.
 * A short wait afterwards shows that nothing more is written.
 */
export async function writes(page, project, by, action) {
  const before = await revisionOf(page, project);
  await action();
  try {
    await waitFor(
      async () => (await revisionOf(page, project)) >= before + by,
      by + " new revision(s) on the host, from " + before,
    );
  } catch (error) {
    // Say what the window shows: an action that wrote nothing usually said why.
    const seen = await page.evaluate(() => ({
      notices: [...document.querySelectorAll(".notices .notice")].map((n) => n.textContent),
      zoom: document.querySelector('[role=status][aria-label="Zoom"]')?.textContent ?? null,
      active: document.activeElement
        ? document.activeElement.tagName + "." + document.activeElement.className
        : null,
      dialogs: [...document.querySelectorAll("[role=dialog]")].map((d) =>
        d.textContent.slice(0, 60),
      ),
      busy: document.querySelector(".shell")?.getAttribute("aria-busy") ?? null,
      lastDrag: window.__dragTrace ?? null,
    }));
    throw new Error(error.message + " (the window shows " + JSON.stringify(seen) + ")", {
      cause: error,
    });
  }
  await settled(page);
  await delay(150);
  const now = await stored(page, project);
  assert.equal(
    now.blueprint.revision,
    before + by,
    "the host holds exactly " + by + " new revision(s)",
  );
  return now;
}
/** Run an action that must not write. Resolves the state. */
export async function writesNothing(page, project, action) {
  const before = await stored(page, project);
  await action();
  await settled(page);
  await delay(150);
  const after = await stored(page, project);
  assert.equal(after.blueprint.revision, before.blueprint.revision, "nothing was written");
  assert.equal(after.fingerprint, before.fingerprint);
  return after;
}

/**
 * Ctrl+N, and the New Project dialog it opens. A press that opens nothing reports what the page
 * saw of the key and of the dialog.
 */
export async function newProjectByKey(page) {
  // Keep what the page saw of the key and of the dialog, for the report of a failure.
  await page.evaluate(() => {
    const trace = (window.__newProjectTrace = []);
    const at = () => Math.round(performance.now());
    const buttons = () =>
      [...document.querySelectorAll('button[aria-label="New Project"]')]
        .map((b) => b.getAttribute("aria-disabled") ?? "on")
        .join("/");
    window.addEventListener(
      "keydown",
      (e) =>
        trace.push(
          at() +
            " keydown " +
            JSON.stringify({
              key: e.key,
              code: e.code,
              keyCode: e.keyCode,
              ctrl: e.ctrlKey,
              shift: e.shiftKey,
              alt: e.altKey,
              meta: e.metaKey,
              composing: e.isComposing,
              caps: e.getModifierState("CapsLock"),
              target: e.target?.tagName,
              buttons: buttons(),
              status: document.querySelector("footer.statusbar")?.textContent,
            }),
        ),
      true,
    );
    // Added after the app's own listener on the window, so it runs after it.
    window.addEventListener("keydown", (e) =>
      trace.push(at() + " after the app: prevented=" + e.defaultPrevented),
    );
    new MutationObserver((records) => {
      for (const record of records) {
        const has = (nodes) =>
          [...nodes].some(
            (n) =>
              n.nodeType === 1 && (n.matches("[role=dialog]") || n.querySelector("[role=dialog]")),
          );
        if (has(record.addedNodes)) trace.push(at() + " dialog added");
        if (has(record.removedNodes)) trace.push(at() + " dialog removed");
      }
    }).observe(document.body, { childList: true, subtree: true });
    trace.push(at() + " watching");
  });
  await page.keyboard.press("Control+N");
  const dialog = page.getByRole("dialog", { name: "New Project" });
  try {
    await dialog.waitFor();
  } catch (error) {
    // Say what the window was doing: a key that opens nothing has more than one cause.
    const hostsNow = await page
      .evaluate(() => window.lemon.call("hosts.list", {}))
      .then(
        (reply) =>
          (reply.result ?? reply).hosts?.map((h) => ({
            ref: h.ref,
            state: h.state,
            reason: h.reason,
            since: h.since,
            lastConnected: h.lastConnected,
            detail: h.detail,
          })) ?? reply,
        (reason) => String(reason),
      );
    const seen = await page.evaluate(() => ({
      start: window.__startTimeline,
      trace: window.__newProjectTrace,
      newProject: [...document.querySelectorAll('button[aria-label="New Project"]')].map(
        (b) =>
          (b.getAttribute("aria-disabled") ?? "on") +
          " " +
          (b.getAttribute("aria-description") ?? ""),
      ),
      focused: document.hasFocus(),
      visibility: document.visibilityState,
      active: document.activeElement
        ? document.activeElement.tagName + "." + document.activeElement.className
        : null,
      status: document.querySelector("footer.statusbar")?.textContent ?? null,
      dialogs: [...document.querySelectorAll("[role=dialog]")].map((d) =>
        d.textContent.slice(0, 60),
      ),
      notices: [...document.querySelectorAll(".notices .notice")].map((n) => n.textContent),
    }));
    // A second press tells a slow start from a key that never works.
    await page.keyboard.press("Control+N");
    seen.secondPressOpens = await dialog.waitFor({ timeout: 3000 }).then(
      () => true,
      () => false,
    );
    seen.hosts = hostsNow;
    seen.clock = Date.now();
    throw new Error("Ctrl+N opened no New Project dialog: " + JSON.stringify(seen), {
      cause: error,
    });
  }
  return dialog;
}

/** Create the Frame lab project through the New Project dialog, by keyboard. Resolves its ID. */
export async function createFrameLab(page) {
  const dialog = await newProjectByKey(page);
  await dialog
    .getByRole("combobox", { name: "Template" })
    .selectOption({ label: "Frame lab sample" });
  await dialog.getByRole("button", { name: "Create" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.locator(".blueprint-canvas .react-flow__viewport").waitFor();
  await page.locator(".panel-bottom .test-detail").waitFor();
  await settled(page);
  const [only] = await projectsOf(page);
  return only.id;
}

/** The notices on screen, as text. */
export function notices(page) {
  return page.locator(".notices .notice").allInnerTexts();
}
export async function assertNoErrorNotice(page, what) {
  assert.equal(
    await page.locator(".notices .notice-error, [role=alert]").count(),
    0,
    "an error is shown after " + what,
  );
}
/** The window still answers: the host replies and the page reacts to a key. */
export async function assertAnswers(page, what) {
  const hello = await within(
    page.evaluate(() => window.lemon.call("hello", {})),
    5000,
    "hello after " + what,
  );
  assert.equal(hello.ok, true, "the host answers after " + what);
  assert.ok(
    await page.locator("header.titlebar").isVisible(),
    "the title bar is visible after " + what,
  );
}

/** The centre of an element on screen. */
export async function centreOf(locator) {
  const box = await locator.boundingBox();
  assert.ok(box, "the element is not on screen");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Press the primary button at `from`, move to `to` in steps and let go. Like a hand, not a script. */
/**
 * What the page saw of the last drag, for the report of a drag that did nothing: where the
 * button went down and up and on what, and whatever can end a drag early.
 */
export function dragTrace(page) {
  return page.evaluate(() => window.__dragTrace ?? null).catch(() => null);
}

async function watchDrag(page) {
  await page.evaluate(() => {
    if (!window.__dragTrace) {
      const name = (el) =>
        el instanceof Element
          ? el.tagName.toLowerCase() +
            (typeof el.className === "string" && el.className
              ? "." + el.className.trim().split(/\s+/).slice(0, 3).join(".")
              : "")
          : String(el && el.constructor ? el.constructor.name : el);
      const note = (e) => {
        const at = "clientX" in e ? " " + Math.round(e.clientX) + "," + Math.round(e.clientY) : "";
        const buttons = "buttons" in e ? " buttons=" + e.buttons : "";
        window.__dragTrace.push(
          Math.round(performance.now()) + " " + e.type + at + buttons + " on " + name(e.target),
        );
        if (window.__dragTrace.length > 40) window.__dragTrace.shift();
      };
      window.__dragTrace = [];
      for (const type of [
        "pointerdown",
        "pointerup",
        "pointercancel",
        "mousedown",
        "mouseup",
        "lostpointercapture",
        "dragstart",
        "contextmenu",
      ])
        document.addEventListener(type, note, true);
      for (const type of ["blur", "focus"]) window.addEventListener(type, note);
      document.addEventListener("visibilitychange", note);
      document.documentElement.addEventListener("mouseleave", note);
    }
    window.__dragTrace.length = 0;
    window.__dragTrace.push(
      Math.round(performance.now()) + " drag starts, focused=" + document.hasFocus(),
    );
  });
}

export async function drag(page, from, to, { steps = 14, modifiers = [] } = {}) {
  await watchDrag(page);
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / steps, from.y + (to.y - from.y) / steps);
  for (let i = 2; i <= steps; i += 1)
    await page.mouse.move(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps,
    );
  await page.mouse.up();
  for (const key of modifiers) await page.keyboard.up(key);
}

/** A card of the canvas, found by its name: "<title>, <kind>". */
export const card = (page, title, kind) => page.getByRole("group", { name: title + ", " + kind });

/**
 * Whether the focused element shows that it has the focus: its outline or box shadow, read with
 * getComputedStyle, differ from the same element without focus. Restores the focus afterwards.
 */
export function focusIndicator(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const read = () => {
      const cs = getComputedStyle(el);
      return {
        outline:
          cs.outlineStyle + " " + cs.outlineWidth + " " + cs.outlineColor + " " + cs.outlineOffset,
        shadow: cs.boxShadow,
        background: cs.backgroundColor,
        border: cs.borderTopColor + " " + cs.borderTopWidth,
      };
    };
    const on = read();
    const outlined = !/^none|^hidden/.test(on.outline) && !/^\S+ 0px/.test(on.outline);
    const shadowed = on.shadow !== "none";
    el.blur();
    const off = read();
    el.focus({ preventScroll: true });
    const changed = on.outline !== off.outline || on.shadow !== off.shadow;
    return {
      on,
      off,
      visible: (outlined || shadowed) && changed,
      restyled: on.background !== off.background || on.border !== off.border,
    };
  });
}

/**
 * Press Tab until the focused element matches. Every stop must show a focus indicator.
 * Resolves the stops, the last one being the match. `back` presses Shift+Tab.
 */
export async function tabTo(page, match, { max = 120, back = false } = {}) {
  const stops = [];
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press(back ? "Shift+Tab" : "Tab");
    const at = await focusOf(page);
    assert.ok(at, "the focus left the window after " + stops.map((s) => s.name).join(" > "));
    const shown = await focusIndicator(page);
    assert.ok(
      shown?.visible,
      JSON.stringify(at) + " has no focus indicator " + JSON.stringify(shown),
    );
    stops.push(at);
    if (match(at)) return stops;
  }
  assert.fail(
    "Tab did not reach the wanted element in " +
      max +
      " presses: " +
      stops.map((s) => s.name).join(" > "),
  );
}

/** The element that has the focus, described. */
export function focusOf(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const region = el.closest(
      "header.titlebar, nav, aside, .tabstrip, .toolbar, .blueprint-canvas, .code-pane, section[aria-label='Bottom panel'], section[aria-label='Side panel'], footer, [role=dialog], [role=menu]",
    );
    return {
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role"),
      name:
        el.getAttribute("aria-label") ||
        el.labels?.[0]?.querySelector?.("span")?.textContent ||
        el.textContent?.trim().slice(0, 40) ||
        el.getAttribute("title") ||
        "",
      region: region
        ? region.tagName.toLowerCase() +
          (region.getAttribute("aria-label")
            ? ":" + region.getAttribute("aria-label")
            : region.className
              ? "." + String(region.className).split(" ")[0]
              : "")
        : "none",
    };
  });
}
