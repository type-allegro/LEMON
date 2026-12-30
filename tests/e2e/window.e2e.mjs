// The window itself: its host, its bridge, its frame and what its page cannot do (docs/desktop.md
// sections 3 and 10).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { FIRST } from "../../desktop/window/bounds.ts";
import {
  call,
  dispose,
  findProcesses,
  hostIs,
  hostProcesses,
  launch,
  launchSecond,
  listAll,
  mainPid,
  makeBox,
  placeOnScreen,
  result,
  waitFor,
  withApp,
  within,
} from "./app.mjs";

const windows = process.platform === "win32";
const linux = process.platform === "linux";
const serving = (box) => hostProcesses(box, "serve").map((found) => found.pid);

/** Closes the window as the person does. Resolves when the program has ended. */
async function closeWindow({ app, page }) {
  const exited = new Promise((done) => app.process().once("exit", done));
  await page.getByRole("button", { name: "Close" }).click();
  await within(exited, 20000, "the program to end after its window closed");
}

/** The host ends by itself 10 s after its window (section 3.2). */
const nothingRuns = (box) =>
  waitFor(() => findProcesses(box.dir).length === 0, "every process of the box to end", 20_000);

/** Runs `body(win)` on the window in the main process. */
const inMain = (app, body, arg) =>
  app.evaluate(
    ({ BrowserWindow }, [source, value]) =>
      new Function("win", "arg", "return (" + source + ")(win, arg)")(
        BrowserWindow.getAllWindows()[0],
        value,
      ),
    [String(body), arg],
  );

test("the window installs its host, starts it apart from itself and reaches it", async () => {
  await withApp(async ({ app, page, box }) => {
    const hello = await result(page, "hello");
    assert.equal(hello.protocol, 1);
    assert.equal(hello.remote, false);
    const version = await app.evaluate(({ app: electron }) => electron.getVersion());
    assert.equal(hello.version, version);
    const program = windows ? ".exe" : "";
    for (const name of ["lemonade-host" + program, "lemonade" + program, "version"])
      assert.ok(existsSync(join(box.root, "bin", name)), name);
    const [serve, ...more] = hostProcesses(box, "serve");
    assert.deepEqual(more, []);
    assert.ok(serve.line.includes(join(box.root, "bin")), serve.line);
    if (windows) assert.notEqual(serve.ppid, mainPid(app), "the host is no child of the window");
    else if (process.platform === "darwin") {
      // The ps of a Mac has no column for the session. It marks the one that leads a session with an s.
      const ps = spawnSync("ps", ["-o", "stat=", "-p", String(serve.pid)], { encoding: "utf8" });
      assert.match(ps.stdout, /s/, "the host has a session of its own");
    } else {
      const ps = spawnSync("ps", ["-o", "sid=", "-p", String(serve.pid)], { encoding: "utf8" });
      assert.equal(Number(ps.stdout), serve.pid, "the host has a session of its own");
    }
    assert.deepEqual(await inMain(app, (win) => win.getMinimumSize()), [480, 640]);
  });
});

test("the page has the three members of the bridge and nothing of Node", async () => {
  await withApp(async ({ page }) => {
    const seen = await page.evaluate(() => ({
      members: Object.keys(window.lemonade).sort(),
      node: [typeof process, typeof require, typeof module, typeof Buffer, typeof ipcRenderer],
    }));
    assert.deepEqual(seen.members, ["act", "call", "on"]);
    assert.deepEqual(new Set(seen.node), new Set(["undefined"]));
    for (const [method, params, kind] of [
      ["shutdown", {}, "unsupported"],
      ["journal.record", {}, "unsupported"],
      ["constructor", {}, "unsupported"],
      [7, {}, "invalid"],
      ["hello", null, "invalid"],
      ["hello", [], "invalid"],
    ]) {
      const reply = await call(page, method, params);
      assert.equal(reply.ok, false, String(method));
      assert.equal(reply.error.kind, kind, String(method));
      assert.ok(reply.error.message.length > 0);
    }
    for (const action of [null, "close", { do: "constructor" }, { do: "quit" }, {}]) {
      const reply = await page.evaluate((a) => window.lemonade.act(a), action);
      assert.equal(reply.error?.kind, "invalid", JSON.stringify(action));
    }
    assert.equal((await result(page, "hello")).protocol, 1, "the host still answers");
  });
});

test("the page stays: no navigation, no second window, no network", async () => {
  await withApp(async ({ app, page }) => {
    const before = page.url();
    assert.match(before, /^file:.*\/dist\/ui\/index\.html$/);
    for (const target of ["https://lemonade.invalid/", "data:text/html,other", "file:///"]) {
      await page.evaluate((url) => void (location.href = url), target);
      await delay(300);
    }
    assert.equal(await page.evaluate(() => window.open("https://lemonade.invalid/")), null);
    const reached = await page.evaluate(() =>
      fetch("https://lemonade.invalid/").then(
        () => true,
        () => false,
      ),
    );
    assert.equal(reached, false);
    assert.equal(page.url(), before);
    assert.equal(app.windows().length, 1);
    // Playwright's own waiting would wait for the navigation that was refused.
    const shown = () => document.querySelector(".window")?.getAttribute("data-host");
    assert.equal(await page.evaluate(shown), "ready");
  });
});

test("closing the window ends everything, and the next window opens where this one was", async () => {
  const box = makeBox({ dataName: "dätä folder" });
  try {
    const first = await launch(box);
    const target = await placeOnScreen(first.app);
    await inMain(first.app, (win, bounds) => win.setBounds(bounds), target);
    const placed = await inMain(first.app, (win) => win.getNormalBounds());
    assert.equal(placed.width, target.width);
    await closeWindow(first);
    await nothingRuns(box);
    const file = join(box.root, "app", "window.json");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ...placed, maximized: false });

    const second = await launch(box);
    assert.deepEqual(await inMain(second.app, (win) => win.getNormalBounds()), placed);
    await second.page.getByRole("button", { name: "Maximize" }).click();
    // Under xvfb there is no window manager that could do it. Where there is one, the window takes
    // a moment to grow, and the page says when it has.
    if (process.platform !== "linux")
      await second.page.getByRole("button", { name: "Restore" }).waitFor();
    const maximized = await inMain(second.app, (win) => win.isMaximized());
    await closeWindow(second);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).maximized, maximized);

    // A damaged file is as good as none: the window stands where the one of none does, and is not
    // maximized. Where the first size fills the room of the screen the system lays the window out, and
    // a Mac calls it maximized: there the two have that in common, whatever pixels it gave them.
    // The system chooses the place of such a window, and a Mac moves it below its menu bar when it
    // shows it: the place is read once the window is on the screen and stands still.
    const opens = async () => {
      const run = await launch(box);
      const room = await run.app.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize);
      const state = (win) => ({ ...win.getBounds(), maximized: win.isMaximized() });
      await waitFor(() => inMain(run.app, (win) => win.isVisible()), "the window on the screen");
      let how = await inMain(run.app, state);
      await waitFor(async () => {
        const before = how;
        await delay(250);
        how = await inMain(run.app, state);
        return JSON.stringify(how) === JSON.stringify(before);
      }, "the window to stand still");
      await closeWindow(run);
      await nothingRuns(box);
      const fills = FIRST.width >= room.width && FIRST.height >= room.height && how.maximized;
      return fills ? { fills } : how;
    };
    writeFileSync(file, "{");
    const damaged = await opens();
    rmSync(file);
    const none = await opens();
    assert.deepEqual(damaged, none);
    if (!none.fills) assert.equal(none.maximized, false);
  } finally {
    await dispose(box);
  }
});

test("a host that ends comes back by itself, and the page says so meanwhile", async () => {
  await withApp(async ({ page, box }) => {
    const [first] = serving(box);
    await page.evaluate(() => {
      window.states = [];
      window.lemonade.on((event) => event.type === "host" && window.states.push(event.host.state));
    });
    process.kill(first, "SIGKILL");
    await waitFor(
      () => page.evaluate(() => window.states.join(" ") === "ready away ready"),
      "the host to go and come back",
      15000,
    );
    assert.equal((await result(page, "hello")).protocol, 1);
    const now = serving(box);
    assert.equal(now.length, 1);
    assert.notEqual(now[0], first);
  });
});

test("without a host program the page says what to do, and the button tries again", async () => {
  const box = makeBox();
  try {
    const none = join(box.dir, "none", "lemonade-host");
    const run = await launch(box, { env: { LEMONADE_HOST_BIN: none }, ready: false });
    await hostIs(run.page, "failed");
    const text = await run.page.locator("main").innerText();
    assert.match(text, /background program is missing\. Install LEMON again\./);
    assert.ok(!text.includes(box.dir), "no path");
    assert.deepEqual(serving(box), []);
    await run.page.getByRole("button", { name: "Start again" }).click();
    await hostIs(run.page, "failed");
    await run.close();
  } finally {
    await dispose(box);
  }
});

test("a second start brings the first window back and ends", async () => {
  await withApp(async ({ app, page, box }) => {
    const before = serving(box);
    await app.evaluate(({ app: electron }) => {
      globalThis.seconds = 0;
      electron.on("second-instance", () => (globalThis.seconds += 1));
    });
    if (windows) await inMain(app, (win) => win.minimize());
    const second = await launchSecond(box);
    assert.equal(second.code, 0);
    await waitFor(() => app.evaluate(() => globalThis.seconds === 1), "the first to hear of it");
    if (windows) await waitFor(() => inMain(app, (win) => !win.isMinimized()), "the window back");
    assert.equal(app.windows().length, 1);
    await hostIs(page, "ready");
    assert.deepEqual(serving(box), before);
  });
});

test("nothing is written outside the data folder", async () => {
  await withApp(async ({ page, box }) => {
    await delay(1500);
    await hostIs(page, "ready");
    // Fontconfig and Mesa keep caches of their own for every program of a person.
    const systems = /^\.cache(\/(fontconfig|mesa_shader_cache)\b.*)?$/;
    assert.deepEqual(
      listAll(box.home).filter((name) => !systems.test(name)),
      [],
    );
    // On Windows the home folder of the person is the box itself.
    assert.deepEqual(readdirSync(box.dir).sort(), ["data", "home", "tmp"]);
    assert.deepEqual(
      listAll(box.root).filter((name) => /Dictionaries/.test(name)),
      [],
    );
  });
});

test("in Korean the window and its buttons are Korean", async () => {
  await withApp(
    async ({ page }) => {
      await page.getByRole("button", { name: "닫기" }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.lang), "ko");
    },
    { env: { LANGUAGE: "ko", LANG: "ko_KR.UTF-8", LC_ALL: "ko_KR.UTF-8" } },
  );
});

test("a settings file without the screens opens the canvas, and Pro the timeline", async () => {
  await withApp(
    async ({ page }) => {
      await page.locator(".cv").waitFor();
      assert.equal(await page.locator(".tl").count(), 0);
      await page.getByRole("radio", { name: "Pro" }).click();
      await page.locator(".tl").waitFor();
      assert.equal(await page.locator(".cv").count(), 0);
    },
    { screens: null },
  );
});

const NO_PROC = !linux && "it reads /proc: a killed window in ended.e2e.mjs shows the same";
test("the host holds no pipe and no socket of the window", { skip: NO_PROC }, async () => {
  // Whoever started LEMON from a script waits for the end of its output, and the host may outlive it.
  await withApp(async ({ app, box }) => {
    const shared = (pid) =>
      readdirSync(`/proc/${pid}/fd`)
        .map((fd) => {
          try {
            return readlinkSync(`/proc/${pid}/fd/${fd}`);
          } catch {
            return "";
          }
        })
        .filter((target) => /^(pipe|socket):/.test(target));
    const own = new Set(shared(mainPid(app)));
    assert.ok(own.size > 0);
    const [host] = serving(box);
    assert.deepEqual(
      shared(host).filter((target) => own.has(target)),
      [],
    );
  });
});
