// The life of the program around its window (docs/desktop.md sections 5.6, 5.7, 10.3, 13 and 18.4):
// calls, settings, a page that crashed, closing, and what it does without a window.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "../host.mjs";
import { sent } from "../app/stand-in-host.mjs";
import { runHook } from "../app/support.mjs";
import {
  act,
  appEnv,
  dispose,
  findProcesses,
  hostIs,
  hostProcesses,
  launch,
  launchSecond,
  listAll,
  makeBox,
  repoRoot,
  result,
  waitFor,
  withApp,
  within,
} from "./app.mjs";
import { playHost } from "./played.mjs";

const windows = process.platform === "win32";
const linux = process.platform === "linux";
const VERSION = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version;

/** Runs `body(electron, arg)` in the main process. */
const inMain = (app, body, arg) =>
  app.evaluate(
    (electron, [source, value]) =>
      new Function("electron", "arg", "return (" + source + ")(electron, arg)")(electron, value),
    [String(body), arg],
  );
const inWindow = (app, body) =>
  inMain(
    app,
    (electron, source) =>
      new Function("win", "return (" + source + ")(win)")(
        electron.BrowserWindow.getAllWindows()[0],
      ),
    String(body),
  );

const exits = (app) => new Promise((done) => app.process().once("exit", (code) => done(code)));

/** What an action answers, which must not be refused. */
async function done(page, action) {
  const reply = await act(page, action);
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.result;
}
const settingsOf = (page) => done(page, { do: "settings", change: {} });

/** The language of this computer. Only on Linux a test can choose it, and appEnv takes English. */
async function systemLanguage(app) {
  if (linux) return "en";
  const known = await inMain(app, ({ app: electron }) => electron.getPreferredSystemLanguages());
  return known[0]?.startsWith("ko") ? "ko" : "en";
}

/** Notes every event of the bridge from now on. */
const hear = (page) =>
  page.evaluate(() => {
    window.heard = [];
    window.lemonade.on((event) => window.heard.push(event));
  });
const heard = (page, type) =>
  page.evaluate((wanted) => window.heard.filter((event) => event.type === wanted), type);

/** Notes every notification in the main process instead of showing it. */
const catchNotices = (app) =>
  inMain(app, ({ Notification }) => {
    globalThis.notices = [];
    Notification.prototype.show = function show() {
      globalThis.notices.push(this);
    };
    globalThis.takenBack = [];
    Notification.prototype.close = function close() {
      globalThis.takenBack.push(this.body);
    };
  });
const notices = (app) =>
  app.evaluate(() => globalThis.notices.map(({ title, body }) => ({ title, body })));
/**
 * The system does not give the window the focus: xvfb gives it to every window that asks. On Windows
 * the program of the host takes it for the window and is believed, and there is none without a handle.
 */
const refuses = (app) =>
  inWindow(app, (win) => {
    win.isFocused = () => false;
    if (process.platform === "win32") win.getNativeWindowHandle = () => Buffer.alloc(8);
  });
const click = (app, at) =>
  app.evaluate((_electron, i) => void globalThis.notices[i].emit("click"), at);

const CALLS = { "claude-code": "UserPromptExpansion", codex: "UserPromptSubmit" };

/** The hook of a conversation in which the person typed `/lemon app`. Resolves its folder. */
async function callFrom(box, conversation, { agent = "claude-code" } = {}) {
  const cwd = join(realpathSync(box.dir), "project " + conversation);
  mkdirSync(cwd, { recursive: true });
  const payload = sent(agent, CALLS[agent], { session_id: conversation, cwd });
  const { code } = await runHook(box.root, agent, payload, { env: appEnv(box) });
  assert.equal(code, 0);
  return cwd;
}

/** The file of a call from before, as the hook left it. */
function calledBefore(box, conversation, called) {
  const cwd = join(realpathSync(box.dir), "project " + conversation);
  mkdirSync(cwd, { recursive: true });
  const call = { v: 1, agent: "claude-code", conversation, cwd, called, times: 1 };
  const folder = join(box.root, "calls", call.agent);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, conversation + ".json"), JSON.stringify(call), { mode: 0o600 });
  return cwd;
}
const projectAt = async (page, cwd) =>
  (await result(page, "app.state")).projects.find((project) => project.root === cwd)?.id;
const shows = (page, project) =>
  waitFor(async () => project && (await settingsOf(page)).project === project, "the project");

// ---- calls ----------------------------------------------------------------------------------

test("a call into a closed app opens it with the conversation that called", async () => {
  // Also on a computer that never had LEMON: the conversation waits behind the first setup.
  for (const settings of [{ setup: true }, null]) {
    const box = makeBox({ dataName: "데이터 a", settings });
    try {
      calledBefore(box, "older", Date.now() - 50_000);
      const cwd = calledBefore(box, "mine", Date.now() - 40_000);
      calledBefore(box, "newer", Date.now() - 30_000);
      const { page, app } = await launch(box, { words: ["--call", "claude-code/mine"] });
      await shows(page, await projectAt(page, cwd));
      await inWindow(app, (win) => win.isVisible());
    } finally {
      await dispose(box);
    }
  }
});

test("the hook starts the closed app, which opens with the conversation that called", async () => {
  const box = makeBox({ dataName: "데이터 a" });
  try {
    // The window was there once, which is how the hook knows the program.
    const { close } = await launch(box);
    await close();
    const windowsOf = () => findProcesses(box.dir).filter(({ line }) => !line.includes(" serve "));
    await waitFor(() => windowsOf().length === 0, "the end of the window");
    const cwd = await callFrom(box, "mine");
    const settings = () => JSON.parse(readFileSync(join(box.root, "app", "settings.json"), "utf8"));
    await waitFor(() => settings().project, "the project of the call", 30_000);
    const client = new Client(box.root);
    const { projects, calls } = await client.rpc("app.state", {});
    await client.close();
    assert.equal(projects.find(({ id }) => id === settings().project).root, cwd);
    assert.deepEqual(
      calls.map(({ conversation }) => conversation),
      ["mine"],
    );
    assert.equal((await launchSecond(box, ["--quit"])).code, 0);
    await waitFor(() => windowsOf().length === 0, "the end of the window that the hook started");
  } finally {
    // Playwright does not know that window, so a test that fails has to end it too.
    await launchSecond(box, ["--quit"]);
    await dispose(box);
  }
});

test("a call into an open app shows its conversation, from the hook and from a second start", async () => {
  await withApp(async ({ app, page, box }) => {
    await catchNotices(app);
    await hear(page);
    const first = await callFrom(box, "first");
    await waitFor(async () => (await heard(page, "show")).length === 1, "the call");
    assert.deepEqual(await heard(page, "show"), [
      {
        type: "show",
        project: await projectAt(page, first),
        call: "claude-code/first",
        request: null,
      },
    ]);
    await callFrom(box, "second", { agent: "codex" });
    await waitFor(async () => (await heard(page, "show")).length === 2, "the second call");
    // The hook did not reach the window in time and starts the program: it finds this one.
    const again = await launchSecond(box, ["--call", "claude-code/first"]);
    assert.equal(again.code, 0);
    await waitFor(async () => (await heard(page, "show")).length === 3, "the first one again");
    assert.equal((await heard(page, "show"))[2].call, "claude-code/first");
    assert.equal(app.windows().length, 1);
    if (linux) assert.equal(await inWindow(app, (win) => win.isFocused()), true);
    await delay(1_500);
    assert.deepEqual(await notices(app), []);
  });
});

test("a call with nonsense opens the window and shows nothing", async () => {
  const box = makeBox();
  try {
    calledBefore(box, "there", Date.now() - 60_000);
    const { app, page } = await launch(box, { words: ["--call", "claude-code/../there"] });
    await hear(page);
    for (const words of [["--call"], ["--call", "vim/there"], ["--call=codex/a b"], ["--what"]])
      assert.equal((await launchSecond(box, words)).code, 0);
    await delay(1_000);
    assert.deepEqual(await heard(page, "show"), []);
    assert.equal(app.windows().length, 1);
  } finally {
    await dispose(box);
  }
});

test("a window that does not get the focus says in one notification that it is open", async () => {
  await withApp(async ({ app, page, box }) => {
    await catchNotices(app);
    await refuses(app);
    const cwd = await callFrom(box, "refused");
    await waitFor(async () => (await notices(app)).length === 1, "the notification");
    await delay(1_500);
    assert.deepEqual(await notices(app), [
      { title: "project refused", body: "LEMON is open for the Claude Code conversation" },
    ]);
    await hear(page);
    await click(app, 0);
    await waitFor(async () => (await heard(page, "show")).length === 1, "the conversation");
    assert.equal((await heard(page, "show"))[0].project, await projectAt(page, cwd));
  });
});

test("the program writes how it is started again, and that start finds the window", async () => {
  await withApp(async ({ box, app }) => {
    const file = join(box.root, "app.json");
    const written = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(Object.keys(written), ["v", "program", "args", "version", "at"]);
    assert.equal(written.v, 1);
    assert.equal(written.version, VERSION);
    assert.ok(Math.abs(Date.now() - written.at) < 60_000);
    // As a hook starts it: without the variables of the agent, in the home folder.
    const env = { ...process.env, HOME: box.home, LEMONADE_ROOT: box.root };
    for (const name of Object.keys(env))
      if (/^(ELECTRON|NODE|npm|LEMON)_/.test(name) || name === "LEMONADE_OS_SANDBOX")
        delete env[name];
    delete env.WAYLAND_DISPLAY;
    const run = (word) =>
      spawnSync(written.program, [...written.args, ...word], {
        cwd: box.home,
        env,
        encoding: "utf8",
      });
    const version = run(["--version"]);
    assert.deepEqual([version.status, version.stdout.trim()], [0, VERSION]);
    assert.equal(run(["--call", "codex/none"]).status, 0);
    assert.equal(app.windows().length, 1);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), written, "a second one leaves it");
  });
});

test("a window beside a newer LEMON leaves the calls to that one", async () => {
  const box = makeBox();
  const file = join(box.root, "app.json");
  const named = (version) =>
    JSON.stringify({ v: 1, program: process.execPath, args: ["-v"], version, at: 1 });
  const afterOpening = async (before) => {
    writeFileSync(file, before);
    const running = await launch(box);
    await running.close();
    return readFileSync(file, "utf8");
  };
  try {
    mkdirSync(box.root, { recursive: true, mode: 0o700 });
    assert.equal(await afterOpening(named("99.0.0")), named("99.0.0"));
    assert.equal(JSON.parse(await afterOpening(named("0.0.1"))).version, VERSION);
  } finally {
    await dispose(box);
  }
});

// ---- settings -------------------------------------------------------------------------------

test("the settings hold over a restart, and each change is told", async () => {
  const box = makeBox({ settings: { setup: true, language: "system" } });
  try {
    const first = await launch(box);
    await hear(first.page);
    const change = {
      mode: "pro",
      zoom: 1.5,
      notify: { requests: false, finished: true },
      panels: { files: 240, timeline: false },
      editor: "zed",
    };
    const now = await done(first.page, { do: "settings", change });
    assert.deepEqual(now, {
      setup: true,
      screens: { lite: "map", pro: "workbench" },
      language: "system",
      brightness: "mode",
      project: null,
      keptClosed: 0,
      updates: true,
      reachable: false,
      ...change,
    });
    assert.deepEqual((await heard(first.page, "settings")).at(-1).settings, now);
    assert.deepEqual((await heard(first.page, "look")).at(-1), {
      type: "look",
      language: await systemLanguage(first.app),
      dark: true,
    });
    assert.equal(await inMain(first.app, ({ nativeTheme }) => nativeTheme.themeSource), "dark");
    for (const wrong of [{ zoom: 3 }, { mode: "x" }, { mode: "lite", colour: 1 }, null]) {
      const reply = await act(first.page, { do: "settings", change: wrong });
      assert.equal(reply.error?.kind, "invalid", JSON.stringify(wrong));
    }
    assert.deepEqual(await settingsOf(first.page), now);
    await first.close();

    const second = await launch(box);
    assert.deepEqual(await settingsOf(second.page), now);
    assert.equal(await inWindow(second.app, (win) => win.webContents.getZoomFactor()), 1.5);
    await second.close();
  } finally {
    await dispose(box);
  }
});

test("a broken settings file is as good as none, and its place is not lost", async () => {
  const box = makeBox();
  const file = join(box.root, "app", "settings.json");
  try {
    writeFileSync(file, '{"mode": "pro", "zoo');
    const first = await launch(box);
    assert.equal((await settingsOf(first.page)).mode, "lite");
    assert.equal((await settingsOf(first.page)).setup, false);
    await done(first.page, { do: "settings", change: { setup: true } });
    await first.close();
    // Values that do not fit are the first ones; the others and what nobody knows stay.
    const saved = { setup: true, mode: "pro", zoom: 40, language: "fr", later: { a: 1 } };
    writeFileSync(file, JSON.stringify(saved));
    const second = await launch(box);
    const now = await settingsOf(second.page);
    assert.deepEqual([now.mode, now.zoom, now.language], ["pro", 1, "system"]);
    await done(second.page, { do: "settings", change: { zoom: 1.1 } });
    await second.close();
    const { later, zoom } = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual([later, zoom], [{ a: 1 }, 1.1]);
  } finally {
    await dispose(box);
  }
});

test("the first setup has a window of its own size, which takes the full one afterwards", async () => {
  const box = makeBox({ settings: null });
  try {
    const { app, page, close } = await launch(box);
    const size = () => inWindow(app, (win) => win.getContentSize());
    const room = await inMain(app, ({ screen }) => screen.getPrimaryDisplay().workAreaSize);
    const fits = (width, height) => [Math.min(width, room.width), Math.min(height, room.height)];
    // A size that fills the room of the screen is the system's to lay out: a Mac calls such a window
    // maximized and gives it the pixels it likes.
    const fills = (width, height) => width >= room.width && height >= room.height;
    const has = async (width, height) => {
      if (fills(width, height) && (await inWindow(app, (win) => win.isMaximized()))) return;
      assert.deepEqual(await size(), fits(width, height));
    };
    await has(1120, 700);
    await done(page, { do: "settings", change: { mode: "pro" } });
    await has(1120, 700);
    await done(page, { do: "settings", change: { setup: true } });
    await waitFor(async () => (await size())[0] === fits(1440, 900)[0], "the full size");
    await has(1440, 900);
    await close();
    const kept = JSON.parse(readFileSync(join(box.root, "app", "window.json"), "utf8"));
    // Such a window is kept as the maximized one it was, with the place the system restores it to.
    if (!(fills(1440, 900) && kept.maximized))
      assert.deepEqual([kept.width, kept.height], fits(1440, 900));
  } finally {
    await dispose(box);
  }
});

test("the window and main speak the language that was chosen at once", async () => {
  await withApp(async ({ app, page, box }) => {
    await catchNotices(app);
    await refuses(app);
    await done(page, { do: "settings", change: { language: "ko" } });
    await page.getByRole("button", { name: "닫기" }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.lang), "ko");
    await callFrom(box, "korean");
    await waitFor(async () => (await notices(app)).length === 1, "the notification");
    assert.equal((await notices(app))[0].body, "Claude Code 대화가 LEMON에 열려 있습니다");
    const korean = (await systemLanguage(app)) === "ko";
    if (korean) {
      await done(page, { do: "settings", change: { language: "en" } });
      await page.getByRole("button", { name: "Close" }).waitFor();
    }
    await done(page, { do: "settings", change: { language: "system" } });
    await page.getByRole("button", { name: korean ? "닫기" : "Close" }).waitFor();
  });
});

test("the size of the interface stays when the page is loaded again", async () => {
  await withApp(async ({ app, page }) => {
    const zoom = () => inWindow(app, (win) => win.webContents.getZoomFactor());
    await done(page, { do: "settings", change: { zoom: 1.25 } });
    assert.equal(await zoom(), 1.25);
    await inWindow(app, (win) => win.webContents.reload());
    await hostIs(page, "ready");
    assert.equal(await zoom(), 1.25);
  });
});

test("brightness follows the system only when it is told to", async () => {
  await withApp(async ({ app, page }) => {
    const source = () => inMain(app, ({ nativeTheme }) => nativeTheme.themeSource);
    for (const [change, wanted] of [
      [{ mode: "lite" }, "light"],
      [{ mode: "pro" }, "dark"],
      [{ brightness: "light" }, "light"],
      [{ brightness: "system" }, "system"],
      [{ brightness: "mode" }, "dark"],
    ]) {
      await done(page, { do: "settings", change });
      assert.equal(await source(), wanted, JSON.stringify(change));
    }
  });
});

// ---- the page and the end -------------------------------------------------------------------

test("a page that crashed is loaded again with its state, three times a minute", async () => {
  await withApp(async ({ app, page }) => {
    await done(page, { do: "settings", change: { mode: "pro" } });
    const crash = async () => {
      await inWindow(app, (win) => {
        const { webContents } = win;
        globalThis.loaded = false;
        webContents.once("did-finish-load", () => (globalThis.loaded = true));
        webContents.debugger.attach();
        void webContents.debugger.sendCommand("Page.crash").catch(() => undefined);
      });
    };
    const shown = () =>
      inWindow(app, (win) =>
        win.webContents.executeJavaScript(
          "[document.querySelector('.window')?.dataset.host, document.documentElement.lang].join()",
        ),
      );
    for (let i = 0; i < 3; i += 1) {
      await crash();
      await waitFor(() => app.evaluate(() => globalThis.loaded), "the page to be loaded again");
      await waitFor(async () => (await shown()) === "ready,en", "its state");
      await inWindow(
        app,
        (win) => win.webContents.debugger.isAttached() && win.webContents.debugger.detach(),
      );
    }
    await crash();
    await delay(2_000);
    assert.equal(await app.evaluate(() => globalThis.loaded), false, "the fourth waits");
    assert.equal(app.process().exitCode, null);
  });
});

/** A window on a played host in which `running` pieces of work run. */
async function working(body, state = { running: 2 }) {
  const box = makeBox();
  try {
    const host = playHost(join(box.dir, "played"), { next: { version: VERSION, ...state } });
    const run = await launch(box, { env: { LEMONADE_HOST_BIN: host.program } });
    await hear(run.page);
    await body({ ...run, host, box });
  } finally {
    await dispose(box);
  }
}
const closeButton = (page) => page.getByRole("button", { name: "Close" }).first();

test("closing while work runs asks once and closes the second time", async () => {
  await working(async ({ app, page, host }) => {
    const gone = exits(app);
    await closeButton(page).click();
    await waitFor(async () => (await heard(page, "closing")).length === 1, "the question");
    assert.deepEqual(await heard(page, "closing"), [{ type: "closing", running: 2, unsaved: 0 }]);
    // The person reads: nothing closes by itself.
    await delay(3_000);
    assert.equal(app.process().exitCode, null);
    void act(page, { do: "close" }).catch(() => undefined);
    assert.equal(await within(gone, 10_000, "the program to end"), 0);
    assert.equal(host.read().running, 2, "the work goes on");
  });
});

test("the work is stopped first when the person says so", async () => {
  await working(async ({ app, page, host }) => {
    const gone = exits(app);
    void act(page, { do: "close", stop: true }).catch(() => undefined);
    assert.equal(await within(gone, 10_000, "the program to end"), 0);
    assert.equal(host.read().running, 0);
  });
  // Work that could not be stopped keeps the window, and says why.
  await working(
    async ({ app, page }) => {
      const reply = await act(page, { do: "close", stop: true });
      assert.equal(reply.error?.message, "It could not be stopped.");
      await delay(500);
      assert.equal(app.process().exitCode, null);
    },
    { running: 1, keeps: true },
  );
});

test("a page that hangs does not keep the window open", async () => {
  await working(async ({ app, page }) => {
    const gone = exits(app);
    void page
      .evaluate(() => {
        for (;;);
      })
      .catch(() => undefined);
    await delay(300);
    const began = Date.now();
    await inWindow(app, (win) => win.close());
    await within(gone, 15_000, "the program to end");
    assert.ok(Date.now() - began >= 1_900, "the page had 2 s");
  });
});

// ---- requests and plans ---------------------------------------------------------------------

const PROJECT = { id: "p-1", name: "budget", above: null, root: "/none", branch: null, git: false };
const request = (id, more = {}) => ({
  id,
  kind: "tool",
  via: "approval",
  project: "p-1",
  call: null,
  session: null,
  agent: "codex",
  subagent: null,
  step: null,
  title: { code: "none", args: {}, text: "Run npm install " + id },
  at: Date.now(),
  where: "both",
  can: [],
  offers: [],
  detail: { kind: "question", questions: [], why: null },
  state: "open",
  ended: null,
  ...more,
});
const checks = { set: null, found: null };
const project = { ...PROJECT, called: 1, opened: null, waiting: 0, checks, joins: true };

test("a request gives one notification while the window has no focus", async () => {
  const seen = {
    projects: [project],
    calls: [],
    requests: [request("old", { at: 1 })],
    running: 0,
  };
  await working(async ({ app, page, host }) => {
    await catchNotices(app);
    const focus = (has) =>
      inMain(
        app,
        ({ BrowserWindow }, value) => {
          BrowserWindow.getAllWindows()[0].isFocused = () => value;
        },
        has,
      );
    await focus(false);
    const ask = (...ids) =>
      host.set({ requests: [...host.read().requests, ...ids.map((id) => request(id))] });
    ask("a");
    await waitFor(async () => (await notices(app)).length === 1, "the notification");
    assert.deepEqual(await notices(app), [
      { title: "budget", body: "Codex asks: Run npm install a" },
    ]);
    await click(app, 0);
    await waitFor(async () => (await heard(page, "show")).length === 1, "the request");
    assert.deepEqual((await heard(page, "show"))[0], {
      type: "show",
      project: "p-1",
      call: null,
      request: "a",
    });
    ask("b", "c");
    await waitFor(async () => (await notices(app)).length === 2, "the second notification");
    assert.equal((await notices(app))[1].body, "2 waiting requests");
    const back = () => app.evaluate(() => globalThis.takenBack);
    assert.deepEqual(await back(), []);
    // All of them were answered in the terminal, and the click comes at the same moment.
    host.set({ requests: [] });
    await waitFor(async () => (await back()).length === 2, "the notifications go");
    assert.deepEqual(await back(), ["Codex asks: Run npm install a", "2 waiting requests"]);
    await click(app, 1);
    await waitFor(async () => (await heard(page, "show")).length === 2, "the project");
    assert.equal((await heard(page, "show"))[1].request, null);
    await done(page, {
      do: "settings",
      change: { notify: { requests: false, finished: true } },
    });
    ask("d");
    host.set({
      plans: {
        "p-1": {
          id: "1",
          title: "Limits",
          state: "done",
          percent: { value: 100, done: 3, total: 3, estimate: false, was: null },
          updated: Date.now(),
        },
      },
    });
    await waitFor(async () => (await notices(app)).length === 3, "the finished plan");
    await delay(2_500);
    assert.deepEqual((await notices(app)).slice(2), [
      { title: "budget", body: "The plan is finished: Limits" },
    ]);
    await focus(true);
    ask("e");
    await delay(2_500);
    assert.equal((await notices(app)).length, 3);
  }, seen);
});

test("the lease says what the person sees", async () => {
  await working(async ({ app, page, host }) => {
    await waitFor(() => host.beat()?.visible === true, "the first beats");
    await done(page, { do: "settings", change: { project: "p-1" } });
    await waitFor(() => host.beat()?.project === "p-1", "the project");
    // The window appears once its page is drawn. A slow computer is still before that here, and a
    // window that is hidden before it appears is shown afterwards.
    await waitFor(() => inWindow(app, (win) => win.isVisible()), "the shown window");
    await inWindow(app, (win) => win.hide());
    await waitFor(() => host.beat()?.visible === false, "the hidden window");
    await inWindow(app, (win) => win.show());
    await waitFor(() => host.beat()?.visible === true && host.beat().focused, "the window again");
  });
});

// ---- without a window -----------------------------------------------------------------------

test("--version and --quit work with and without an open window", async () => {
  const box = makeBox({ settings: null });
  try {
    const version = await launchSecond(box, ["--version"]);
    assert.deepEqual([version.code, version.out.trim()], [0, VERSION]);
    const none = await launchSecond(box, ["--quit"]);
    assert.equal(none.code, 0);
    assert.deepEqual(listAll(box.root), [], "nothing is made for it");

    const { app, page } = await launch(box);
    assert.equal((await launchSecond(box, ["--version"])).out.trim(), VERSION);
    await hostIs(page, "ready");
    const gone = exits(app);
    const quit = await launchSecond(box, ["--quit"]);
    assert.equal(quit.code, 0);
    assert.equal(await within(gone, 2_000, "the window to be gone already"), 0);
    assert.equal((await launchSecond(box, ["--quit"])).code, 0);
  } finally {
    await dispose(box);
  }
});

test("--quit closes a window in which work runs without its question", async () => {
  await working(async ({ app, box }) => {
    const gone = exits(app);
    assert.equal((await launchSecond(box, ["--quit"])).code, 0);
    assert.equal(await within(gone, 2_000, "the window to be gone already"), 0);
  });
});

const NO_SIGNAL = windows && "Windows sends messages, no signals: ended.e2e.mjs has them";
test("a window that is told to end by the system does so", { skip: NO_SIGNAL }, async () => {
  await working(async ({ app }) => {
    const gone = exits(app);
    process.kill(app.process().pid, "SIGTERM");
    await within(gone, 10_000, "the program to end");
  });
});

// ---- the frame ------------------------------------------------------------------------------

const NO_CLASS = !linux && "only X11 has WM_CLASS";
test("the system knows the window by its name", { skip: NO_CLASS }, async () => {
  await withApp(async ({ app }) => {
    const id = await inWindow(app, (win) => win.getNativeWindowHandle().readUInt32LE(0));
    const said = execFileSync("xprop", ["-id", String(id), "WM_CLASS"], { encoding: "utf8" });
    assert.equal(said.trim(), 'WM_CLASS(STRING) = "lemonade", "lemonade"');
  });
});

test("--quit and --disconnect end where the data folder cannot be made", async () => {
  const box = makeBox({ settings: null });
  try {
    writeFileSync(box.root, "a file where the folder belongs");
    const quit = await launchSecond(box, ["--quit"]);
    assert.equal(quit.code, 0);
    const disconnect = await launchSecond(box, ["--disconnect"]);
    assert.equal(typeof disconnect.code, "number");
    assert.ok(!existsSync(join(box.person, ".claude")));
    assert.deepEqual(findProcesses(box.dir), []);
  } finally {
    await dispose(box);
  }
});
