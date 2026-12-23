import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  appEnv,
  call,
  dispose,
  electronPath,
  findProcesses,
  hostProcesses,
  launch,
  launchSecond,
  listAll,
  mainPid,
  makeBox,
  pipeExists,
  pipeName,
  processTable,
  repoRoot,
  result,
  sandboxUnavailable,
  statusText,
  waitFor,
  windowsOf,
  withApp,
  within,
} from "./app.mjs";

const off = sandboxUnavailable();
const windows = process.platform === "win32";
const KINDS = ["invalid", "not_found", "stale", "conflict", "unsupported", "damaged", "internal"];

/** Close the app the way a user does: through its window. Resolves when the app has ended. */
async function closeWindow(run) {
  const exited = new Promise((done) => run.app.process().once("exit", done));
  await run.page.evaluate(() => window.lemon.windowAction("close"));
  await within(exited, 20000, "the app to quit after its window closed");
}

/** After the app has ended nothing of the box may run: no host, no bridge, no Chromium helper. */
async function assertNothingRuns(box) {
  await waitFor(() => findProcesses(box.dir).length === 0, "the processes of the box to end");
  assert.deepEqual(findProcesses(box.dir), []);
}

/** What the host listens on: a named pipe on Windows, a socket file in the data folder elsewhere. */
function hostEndpointExists(box) {
  return windows ? pipeExists(pipeName(box.host)) : existsSync(join(box.host, "host.sock"));
}

test("the window opens and shows the connection made by a real hello", async () => {
  await withApp(async ({ app, page, box }) => {
    assert.match(await statusText(page), /Connected/);
    const hello = await result(page, "hello");
    assert.equal(hello.protocol, 1);
    assert.equal(hello.remote, false);
    assert.equal(typeof hello.host, "string");
    // The app started its own host inside the temporary data folder.
    assert.equal(hostProcesses(box, "serve").length, 1);
    assert.ok(hostEndpointExists(box), "the host listens");
    if (windows) {
      // The named pipe is the only endpoint: no socket file, and the pipe name belongs to this
      // data folder alone (LEMON-, then 32 hex digits).
      assert.ok(!existsSync(join(box.host, "host.sock")));
      assert.match(pipeName(box.host), /^LEMON-[0-9a-f]{32}$/);
    }
    const window = await app.evaluate(({ BrowserWindow }) => {
      const [first] = BrowserWindow.getAllWindows();
      return { count: BrowserWindow.getAllWindows().length, min: first.getMinimumSize() };
    });
    assert.deepEqual(window, { count: 1, min: [880, 560] });
  });
});

test("the host is detached from the window and shows no console window", async () => {
  await withApp(async ({ box }) => {
    const [serve] = hostProcesses(box, "serve");
    assert.ok(serve, "the host runs");
    if (!windows) {
      // Unix: the host leads a session of its own (setsid), so it is not in the app's session or
      // process group and a signal to the window's group does not reach it.
      const session = spawnSync("ps", ["-o", "sid=", "-p", String(serve.pid)], {
        encoding: "utf8",
      });
      assert.equal(Number(session.stdout.trim()), serve.pid, "the host leads its own session");
      return;
    }
    // Windows: the host was started by lemon-host start, which ended at once, so the app is not
    // its parent, and the host is not in the app's process tree for good.
    const table = processTable();
    assert.ok(!table.some((p) => p.pid === serve.ppid), "its starter has ended");
    // Windows gives a console program a console window unless it is hidden. The window may sit
    // on the host or on its console host (conhost.exe), a child of the host.
    const family = [serve.pid, ...table.filter((p) => p.ppid === serve.pid).map((p) => p.pid)];
    const shown = windowsOf(family).filter((w) => w.visible);
    assert.deepEqual(shown, [], "no visible window belongs to the host");
  });
});

test("a host that outlives the app holds none of the app's handles", async () => {
  // Whoever starts LEMON from a script or a test waits for the end of the output pipes. A host
  // that inherited them keeps them open for as long as it lives. Kill the app without any
  // clean-up, as a crash would, and the pipes must close while the host still runs.
  const box = makeBox();
  try {
    const run = await launch(box);
    const shell = run.app.process();
    const closed = new Promise((done) => shell.once("close", done));
    assert.equal(hostProcesses(box, "serve").length, 1);
    process.kill(mainPid(run.app), "SIGKILL");
    await within(closed, 15000, "the output pipes of the app to close");
    assert.equal(hostProcesses(box, "serve").length, 1, "the host still runs");
    assert.ok(hostEndpointExists(box), "and still listens");
  } finally {
    await dispose(box);
  }
});

test("window.lemon has exactly three members and the renderer has no Node", async () => {
  await withApp(async ({ app, page }) => {
    const seen = await page.evaluate(() => ({
      members: Object.getOwnPropertyNames(window.lemon).sort(),
      call: typeof window.lemon.call,
      windowAction: typeof window.lemon.windowAction,
      info: window.lemon.info,
      process: typeof process,
      require: typeof require,
      module: typeof module,
      buffer: typeof Buffer,
      electron: typeof electron,
      ipcRenderer: typeof ipcRenderer,
    }));
    assert.deepEqual(seen.members, ["call", "info", "windowAction"]);
    assert.equal(seen.call, "function");
    assert.equal(seen.windowAction, "function");
    assert.deepEqual(Object.keys(seen.info).sort(), ["osSandbox", "platform", "version"]);
    assert.equal(seen.info.platform, process.platform);
    assert.equal(typeof seen.info.version, "string");
    assert.equal(seen.info.osSandbox, !off);
    if (windows) {
      // Windows always has the Chromium sandbox (decision 005). Say it plainly, and ask Chromium
      // too: the page process is a sandboxed process, not just a process whose flag says so.
      assert.equal(off, false, "the sandbox is never switched off on Windows");
      assert.equal(seen.info.osSandbox, true);
      const metrics = await app.evaluate(({ app: electron }) =>
        electron
          .getAppMetrics()
          .map(({ type, sandboxed }) => ({ type, sandboxed: sandboxed === true })),
      );
      const pages = metrics.filter((m) => m.type === "Tab");
      assert.ok(pages.length >= 1, "a page process exists");
      assert.deepEqual(
        pages.filter((m) => !m.sandboxed),
        [],
        "every page process is sandboxed",
      );
    }
    for (const name of ["process", "require", "module", "buffer", "electron", "ipcRenderer"]) {
      assert.equal(seen[name], "undefined", name);
    }
  });
});

test("shutdown, unknown methods and bad params are rejected with a kind", async () => {
  await withApp(async ({ page }) => {
    const outcomes = await page.evaluate(async () => {
      const oversize = "x".repeat(17 * 1024 * 1024);
      const cases = {
        shutdown: ["shutdown", {}],
        shutdownWithoutParams: ["shutdown"],
        unknown: ["project.explode", {}],
        notAString: [42, {}],
        array: ["hello", []],
        nothing: ["hello", null],
        text: ["hello", "text"],
        number: ["hello", 7],
        missing: ["hello", undefined],
        oversize: ["project.open", { project: oversize }],
        hostAnswer: ["project.open", {}],
      };
      const out = {};
      for (const [name, [method, params]] of Object.entries(cases)) {
        // A refusal is a resolved reply, because an Error loses its kind on the context bridge.
        const reply = await window.lemon.call(method, params);
        out[name] = reply.ok
          ? { rejected: false }
          : { rejected: true, kind: reply.error.kind, message: reply.error.message };
      }
      return out;
    });
    const expected = {
      shutdown: "unsupported",
      // docs/remote.md section 4 checks the params before it looks the method up.
      shutdownWithoutParams: "invalid",
      unknown: "unsupported",
      // A method that is not a name is refused for its syntax, before any list is read.
      notAString: "invalid",
      array: "invalid",
      nothing: "invalid",
      text: "invalid",
      number: "invalid",
      missing: "invalid",
      oversize: "invalid",
    };
    for (const [name, kind] of Object.entries(expected)) {
      const got = outcomes[name];
      assert.equal(got.rejected, true, name);
      assert.equal(got.kind, kind, name);
      assert.ok(got.message.length > 0, name + " has a message");
    }
    // A method on the allow-list reaches the host. Whatever it answers, the rejection has a kind
    // from the protocol and a message.
    const answer = outcomes.hostAnswer;
    if (answer.rejected) {
      assert.ok(KINDS.includes(answer.kind), "kind " + answer.kind);
      assert.ok(answer.message.length > 0);
    }
    // Options are checked too: an unknown host and an unknown option are refused.
    assert.equal(
      (await call(page, "hello", {}, { host: "h-0123456789abcdef" })).error.kind,
      "not_found",
    );
    assert.equal((await call(page, "hello", {}, { other: 1 })).error.kind, "invalid");
    assert.equal((await call(page, "hello", {}, "local")).error.kind, "invalid");
    assert.equal((await result(page, "hello", {}, { host: "local" })).protocol, 1);
    // None of that stopped the host.
    assert.equal((await result(page, "hello")).protocol, 1);
  });
});

test("navigation and new windows leave the app page in place", async () => {
  await withApp(async ({ app, page }) => {
    const before = page.url();
    assert.match(before, /^file:.*\/dist\/ui\/index\.html$/);
    await page.evaluate(() => {
      location.href = "https://lemon-blocked.invalid/";
    });
    await delay(400);
    await page.evaluate(() => location.assign("data:text/html,<p>other</p>"));
    await delay(400);
    const opened = await page.evaluate(
      () => window.open("https://lemon-blocked.invalid/") === null,
    );
    await delay(400);
    assert.equal(opened, true);
    assert.equal(app.windows().length, 1);
    assert.equal(page.url(), before);
    assert.match(await statusText(page), /Connected/);
    const info = await app.evaluate(({ BrowserWindow }) => {
      const [first] = BrowserWindow.getAllWindows();
      return { count: BrowserWindow.getAllWindows().length, url: first.webContents.getURL() };
    });
    assert.deepEqual(info, { count: 1, url: before });
  });
});

test("closing the last window stops the idle host and a second launch works", async () => {
  const box = makeBox();
  try {
    const first = await launch(box);
    assert.equal(hostProcesses(box, "serve").length, 1);
    await closeWindow(first);
    await waitFor(() => hostProcesses(box, "serve").length === 0, "the host to stop");
    assert.equal(hostProcesses(box, "client").length, 0);
    assert.ok(existsSync(join(box.data, "window.json")), "window bounds are remembered");
    // Nothing of the first run is left: no helper of the app, and nothing listens any more.
    await assertNothingRuns(box);
    assert.ok(!hostEndpointExists(box), "the host stopped listening");

    const second = await launch(box);
    assert.match(await statusText(second.page), /Connected/);
    assert.equal(hostProcesses(box, "serve").length, 1);
    await second.close();
    await waitFor(() => hostProcesses(box, "serve").length === 0, "the host to stop");
    await assertNothingRuns(box);
  } finally {
    await dispose(box);
  }
});

test("a lost bridge connection comes back by itself and says away meanwhile", async () => {
  await withApp(async ({ page, box }) => {
    const [bridge, ...others] = hostProcesses(box, "client");
    assert.ok(bridge, "the bridge child exists");
    assert.deepEqual(others, [], "one connection per host");
    process.kill(bridge.pid, "SIGKILL");
    await waitFor(
      () => hostProcesses(box, "client").every((p) => p.pid !== bridge.pid),
      "the bridge child to end",
    );
    // docs/remote.md section 4: a call on a lost host is refused as away at once, nothing is
    // queued, and the child is started again after the backoff (0.5 s the first time).
    const replies = [];
    await waitFor(async () => {
      const reply = await call(page, "hello");
      replies.push(reply);
      return reply.ok;
    }, "the connection to come back");
    for (const reply of replies.filter((r) => !r.ok)) assert.equal(reply.error.kind, "away");
    assert.equal(replies.at(-1).result.protocol, 1);
    const [again, ...more] = hostProcesses(box, "client");
    assert.ok(again && again.pid !== bridge.pid, "a new bridge child");
    assert.deepEqual(more, []);
    assert.equal(hostProcesses(box, "serve").length, 1);
    assert.match(await statusText(page), /Connected/);
  });
});

test("with LEMON_OS_SANDBOX=off info.osSandbox is false", async () => {
  await withApp(
    async ({ page }) => {
      assert.equal(await page.evaluate(() => window.lemon.info.osSandbox), false);
    },
    { env: { LEMON_OS_SANDBOX: "off" } },
  );
});

test("a missing host program shows a plain error page without paths", async () => {
  const box = makeBox();
  try {
    const missing = join(box.dir, "no-such-folder", "lemon-host");
    const run = await launch(box, { env: { LEMON_HOST_BIN: missing }, ready: false });
    await waitFor(
      async () => (await run.page.locator("body").innerText()).includes("could not start"),
      "the error page",
      15000,
    );
    const text = await run.page.locator("body").innerText();
    assert.ok(!text.includes(box.dir) && !text.includes("no-such-folder"), text);
    assert.match(text, /host program was not found/);
    assert.equal(await run.page.evaluate(() => typeof window.lemon), "undefined");
    assert.equal(hostProcesses(box, "serve", "").length, 0, "no host was started");
    await run.close();
  } finally {
    await dispose(box);
  }
});

test("a host program that starts but never answers ends at the error page", async () => {
  // The stand-in is node itself. The host program is started as "node serve --root <dir>" and
  // "node client --root <dir>", and node runs the script of that name in its working folder. Both
  // scripts block forever: the program starts, and nothing ever answers. On Windows the app runs
  // "node start --root <dir>" instead of serve, and start.js does what lemon-host start does:
  // it starts serve detached, prints its process ID and ends at once. (NODE_OPTIONS cannot carry
  // a preload here, Playwright removes it from the environment of the app.)
  const box = makeBox();
  try {
    const folder = join(box.dir, "stand-in");
    mkdirSync(folder);
    for (const name of ["serve.js", "client.js"]) {
      writeFileSync(
        join(folder, name),
        "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);\n",
      );
    }
    // import() works whether node reads the file as CommonJS or as a module. Node makes its own
    // standard handles non-inheritable when it starts, so serve does not hold the pipe on which
    // the app reads the process ID, and start's end closes it.
    writeFileSync(
      join(folder, "start.js"),
      'import("node:child_process").then(({ spawn }) => {\n' +
        '  const serve = spawn(process.execPath, ["serve", ...process.argv.slice(2)], {\n' +
        '    detached: true,\n    stdio: "ignore",\n    windowsHide: true,\n  });\n' +
        "  serve.unref();\n" +
        '  process.stdout.write(serve.pid + "\\n");\n' +
        "});\n",
    );
    const run = await launch(box, {
      ready: false,
      cwd: folder,
      env: { LEMON_HOST_BIN: process.execPath },
    });
    // The start limit is 10 seconds after the program was started, plus the first probe.
    await waitFor(
      async () => (await run.page.locator("body").innerText()).includes("could not start"),
      "the error page after the start limit",
      45000,
    );
    const text = await run.page.locator("body").innerText();
    assert.match(text, /did not answer within 10 seconds/);
    assert.ok(!text.includes(box.dir) && !text.includes("stand-in"), text);
    assert.equal(await run.page.evaluate(() => typeof window.lemon), "undefined");
    // The program was started and is still there: it stopped answering, it did not fail to start.
    assert.equal(hostProcesses(box, "serve", "").length, 1, "the stand-in still runs");
    await run.close();
  } finally {
    // dispose ends the stand-in, which no shutdown request can reach.
    await dispose(box);
  }
});

test("a second launch on the same data folder hands over to the first and ends", async () => {
  await withApp(async ({ app, page, box }) => {
    await app.evaluate(({ app: electron }) => {
      globalThis.heardSecond = 0;
      electron.on("second-instance", () => {
        globalThis.heardSecond += 1;
      });
    });
    const before = hostProcesses(box, "serve").map((p) => p.pid);
    if (windows) {
      // Electron restores a minimized window of the first instance. Under xvfb there is no window
      // manager to minimize, so only Windows can make this observation.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
      await waitFor(
        () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()),
        "the window to minimize",
      );
    }
    const second = await launchSecond(box);
    assert.equal(second.code, 0, "the second launch ended without an error");
    await waitFor(
      () => app.evaluate(() => globalThis.heardSecond === 1),
      "the first app to hear of the second launch",
    );
    if (windows) {
      await waitFor(
        async () =>
          !(await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].isMinimized(),
          )),
        "the window to be restored",
      );
    }
    // Still one window, still the same host, and the second launch left nothing running.
    assert.equal(app.windows().length, 1);
    assert.match(await statusText(page), /Connected/);
    assert.deepEqual(
      hostProcesses(box, "serve").map((p) => p.pid),
      before,
    );
  });
});

test("the window bounds are restored, also a maximized window", async () => {
  const box = makeBox();
  const target = { x: 60, y: 50, width: 1000, height: 640 };
  const normal = (run) =>
    run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNormalBounds());
  const saved = () => JSON.parse(readFileSync(join(box.data, "window.json"), "utf8"));
  try {
    // First run: move and size the window, close it, and the file has what the window had.
    const first = await launch(box);
    await first.app.evaluate(({ BrowserWindow }, bounds) => {
      BrowserWindow.getAllWindows()[0].setBounds(bounds);
    }, target);
    const placed = await normal(first);
    assert.equal(placed.width, target.width);
    assert.equal(placed.height, target.height);
    await closeWindow(first);
    assert.deepEqual(saved(), { ...placed, maximized: false });

    // Second run: the window comes back where it was. Then maximize it.
    const second = await launch(box);
    assert.deepEqual(await normal(second), placed);
    assert.equal(
      await second.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isMaximized(),
      ),
      false,
    );
    const maximized = await second.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.maximize();
      return new Promise((done) => {
        const start = Date.now();
        const look = () =>
          win.isMaximized() || Date.now() - start > 3000
            ? done(win.isMaximized())
            : setTimeout(look, 50);
        look();
      });
    });
    // Windows always maximizes. Under xvfb there is no window manager that could.
    if (windows) assert.equal(maximized, true, "the window maximized");
    await closeWindow(second);
    assert.deepEqual(saved(), { ...placed, maximized });

    // Third run: a maximized window stays maximized and remembers its normal size.
    const third = await launch(box);
    assert.equal(
      await third.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isMaximized(),
      ),
      maximized,
    );
    assert.deepEqual(await normal(third), placed);
    await closeWindow(third);
    await assertNothingRuns(box);
  } finally {
    await dispose(box);
  }
});

test("a data folder with a space and a non-ASCII character keeps its projects", async () => {
  const box = makeBox({ dataName: "Lemon dätä 데이터" });
  try {
    assert.match(box.data, / /);
    assert.match(box.data, /[^\u0000-\u007f]/);
    const first = await launch(box);
    assert.equal(hostProcesses(box, "serve").length, 1, "the host found by its folder");
    assert.ok(hostEndpointExists(box), "the host listens");
    assert.deepEqual(await result(first.page, "project.list"), { projects: [] });
    await result(first.page, "project.create", {
      template: "blank",
      name: "Zürich 프로젝트",
      goal: "A project in a folder with a space",
    });
    const listed = (await result(first.page, "project.list")).projects;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].name, "Zürich 프로젝트");
    await closeWindow(first);
    await waitFor(() => hostProcesses(box, "serve").length === 0, "the host to stop");
    assert.ok(
      existsSync(join(box.host, "store", "projects")),
      "the project is stored in the folder",
    );

    const second = await launch(box);
    assert.match(await statusText(second.page), /Connected/);
    const again = (await result(second.page, "project.list")).projects;
    assert.deepEqual(again, listed, "the project is still listed");
    await second.close();
    await waitFor(() => hostProcesses(box, "serve").length === 0, "the host to stop");
    await assertNothingRuns(box);
  } finally {
    await dispose(box);
  }
});

/**
 * What may appear in the profile and the temporary folder of an app whose data folder is
 * elsewhere, as paths relative to the profile (home) or the temporary folder.
 */
function allowedOutside() {
  if (windows) {
    // Measured on Windows 10 (19045) with the host started through lemon-host start: nothing
    // appears here (6 runs, with and without the test's own PowerShell). The app used to run
    // Windows PowerShell to start the host, whose start made the shell libraries create
    // AppData\Local\Microsoft\Windows\Caches; it runs none now. The entries are what Windows or a
    // graphics driver may add on another machine. Nothing of LEMON writes here. Paths are
    // relative to the home folder: the app gets its AppData\Local from there through LOCALAPPDATA.
    return [
      // The Direct3D runtime (d3d11.dll, d3dcompiler) of Windows keeps compiled shaders here when
      // the GPU process of Chromium compiles one.
      "AppData/Local/D3DSCache",
      // The graphics drivers (NVIDIA, AMD, Intel) keep their own shader caches next to it.
      "AppData/Local/NVIDIA",
      "AppData/Local/AMD",
      "AppData/Local/Intel",
      // The folders above are created below these two, which are created for them.
      "AppData",
      "AppData/Local",
    ];
  }
  return [
    // Chromium and the system libraries keep their own caches in the home folder.
    // ~/.cache and ~/.local are created by whoever writes the first file below them.
    ".cache",
    ".local",
    ".local/share",
    // Fontconfig (libfontconfig) caches the system fonts.
    ".cache/fontconfig",
    // Mesa (libGL, the software renderer of xvfb) keeps compiled shaders.
    ".cache/mesa_shader_cache",
  ];
}
/** Folders below which everything is allowed, with the reason. */
function allowedBelow() {
  if (windows) {
    return [
      "AppData/Local/D3DSCache/",
      "AppData/Local/NVIDIA/",
      "AppData/Local/AMD/",
      "AppData/Local/Intel/",
    ];
  }
  return [
    ".cache/fontconfig/",
    ".cache/mesa_shader_cache/",
    // The certificate database of NSS (libnss3), which Chromium opens for TLS.
    ".local/share/pki/",
  ];
}

test("nothing is created outside the temporary data folder", async () => {
  const box = makeBox();
  try {
    const run = await launch(box);
    assert.deepEqual(await result(run.page, "project.list"), { projects: [] });
    await run.close();
    await waitFor(() => hostProcesses(box, "serve").length === 0, "the host to stop");
    await assertNothingRuns(box);
    const allowed = allowedOutside();
    const below = allowedBelow();
    const outside = [...listAll(box.home), ...listAll(box.tmp, box.tmp)].filter(
      (path) =>
        !allowed.includes(path) &&
        !below.some((folder) => path === folder.slice(0, -1) || path.startsWith(folder)),
    );
    assert.deepEqual(outside, [], "created outside the data folder");
    // The box itself holds the data folder, the home folder and the temporary folder, nothing else.
    // On Windows the box is the app's profile folder. Measured on Windows 10 (19045): a Windows
    // PowerShell started with the app's environment makes Windows create the profile's known
    // folders here (AppData, AppData\Local and AppData\Roaming, empty), but the app starts its
    // host through lemon-host start and runs none, and the test's own PowerShell (the process
    // table) runs with this process's profile: nothing appears (6 runs).
    assert.deepEqual(
      listAll(box.dir, box.dir).filter((path) => !/^(data|home|tmp)(\/|$)/.test(path)),
      [],
    );
    assert.ok(existsSync(join(box.data, "host")));
  } finally {
    await dispose(box);
  }
});

/** The sockets of the given processes that reach beyond this machine, read from `ss -tuanp`. */
function remoteSockets(pids) {
  const table = spawnSync("ss", ["-tuanp"], { encoding: "utf8" });
  if (table.error || table.status !== 0) return null;
  const loopback = /^(127\.|\[?::1\]?|\[?::ffff:127\.)/;
  return table.stdout.split("\n").filter((line) => {
    const own = [...line.matchAll(/pid=(\d+)/g)].some((m) => pids.has(Number(m[1])));
    if (!own) return false;
    const cols = line.trim().split(/\s+/);
    const peer = cols[5] ?? "";
    if (/^(LISTEN|UNCONN)$/.test(cols[1])) return false;
    return !loopback.test(peer) && !/^(\*|0\.0\.0\.0|\[::\])/.test(peer);
  });
}

test("a start under a Korean locale reaches no network and downloads no dictionary", async () => {
  // Chromium's spell checker reads the system language and fetches its dictionary from a Google
  // address. LEMON's window needs no network: its page is a local file, and the host program does
  // its own networking.
  const box = makeBox();
  try {
    const run = await launch(box, {
      env: { LANG: "ko_KR.UTF-8", LC_ALL: "ko_KR.UTF-8", LANGUAGE: "ko" },
    });
    await delay(15000);
    const dictionaries = listAll(box.data).filter((path) =>
      /(^|\/)Dictionaries(\/|$)|\.bdic$/i.test(path),
    );
    assert.deepEqual(dictionaries, [], "a dictionary was put into the data folder");
    if (process.platform === "linux") {
      // Every process of the app except the host program, which is outside the window's tree.
      const hostPids = new Set(hostProcesses(box, "serve").map((p) => p.pid));
      const table = processTable();
      const pids = new Set([mainPid(run.app)]);
      for (let grew = true; grew;) {
        grew = false;
        for (const p of table)
          if (!pids.has(p.pid) && !hostPids.has(p.pid) && pids.has(p.ppid)) {
            pids.add(p.pid);
            grew = true;
          }
      }
      const remote = remoteSockets(pids);
      if (remote === null) console.log("# ss is not available: the socket check was skipped");
      else assert.deepEqual(remote, [], "the app opened a connection to another computer");
    }
    await run.close();
  } finally {
    await dispose(box);
  }
});

test("a data folder that cannot be created ends with one message, the same sentence on stderr and a non-zero exit", async () => {
  const box = makeBox();
  try {
    // A folder below a file cannot be created on any system. On Linux a folder without write
    // permission is the second case (not for root, who may write anywhere).
    const blocker = join(box.dir, "a-file");
    writeFileSync(blocker, "not a folder");
    const cases = [{ name: "below a file", data: join(blocker, "LEMON data"), watch: null }];
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const locked = join(box.dir, "locked");
      mkdirSync(locked);
      chmodSync(locked, 0o500);
      cases.push({
        name: "in a folder without write permission",
        data: join(locked, "LEMON data"),
        watch: locked,
      });
    }
    const sentence = /^The data folder cannot be created or written: .+ \([A-Z]+\)\.$/;
    for (const one of cases) {
      const label = one.name;
      // The same start twice: once to read stderr, once with the window to close it.
      const env = appEnv(box, { LEMON_DATA_DIR: one.data });
      const args = [
        ...(off ? ["--no-sandbox"] : []),
        ...(process.platform === "linux" ? ["--ozone-platform=x11"] : []),
        repoRoot,
      ];
      const child = spawn(electronPath, args, {
        cwd: repoRoot,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let said = "";
      child.stderr.on("data", (chunk) => (said += chunk));
      child.stdout.on("data", (chunk) => (said += chunk));
      const exited = new Promise((done) =>
        child.once("exit", (code, signal) => done({ code, signal })),
      );
      try {
        await waitFor(
          () => said.includes("The data folder cannot be created or written"),
          "the sentence on stderr (" + label + ")",
          20000,
        );
      } finally {
        child.kill("SIGKILL");
        await exited;
      }
      const lines = said
        .split(/\r?\n/)
        .filter((l) => l.includes("The data folder cannot be created or written"));
      assert.equal(lines.length, 1, label + ": the sentence once on stderr: " + said);
      assert.match(lines[0], sentence, label);
      assert.ok(!/\n\s+at /.test(said), label + ": no stack trace on stderr: " + said);
      assert.ok(
        !/EACCES: permission denied|Error:/.test(said.replace(lines[0], "")),
        label + ": no uncaught error: " + said,
      );
      await waitFor(
        () => findProcesses(box.dir).length === 0,
        "the processes of the first start to end (" + label + ")",
        20000,
      );

      // The window says it, closes on request, and the app ends with a non-zero code.
      const run = await launch(box, { env: { LEMON_DATA_DIR: one.data }, ready: false });
      const shell = run.app.process();
      const ended = new Promise((done) =>
        shell.once("exit", (code, signal) => done({ code, signal })),
      );
      try {
        await waitFor(
          async () => (await run.page.locator("body").innerText()).includes("could not start"),
          "the message (" + label + ")",
          15000,
        );
        const text = await run.page.locator("body").innerText();
        assert.match(text, /LEMON could not start/);
        assert.ok(text.includes("The data folder cannot be created or written"), text);
        assert.equal(await run.page.evaluate(() => typeof window.lemon), "undefined");
        assert.equal(hostProcesses(box, "serve", "").length, 0, label + ": no host was started");
        // The message is closed by the person: the window goes away and the app ends.
        await run.app.evaluate(({ BrowserWindow }) => {
          for (const w of BrowserWindow.getAllWindows()) w.close();
        });
        const end = await within(
          ended,
          20000,
          "the app to end after the message was closed (" + label + ")",
        );
        assert.ok(end.code !== 0, label + ": the exit code is not zero: " + JSON.stringify(end));
        assert.equal(end.code, 1, label);
      } finally {
        await run.close();
      }
      await assertNothingRuns(box);
      // Nothing was created: not the data folder, and nothing beside it.
      assert.ok(!existsSync(one.data), label + ": the data folder was not created");
      if (one.watch) {
        assert.deepEqual(listAll(one.watch), [], label + ": nothing beside the data folder");
        assert.equal(statSync(one.watch).mode & 0o777, 0o500, label + ": the folder is as it was");
      }
    }
  } finally {
    for (const name of ["locked"]) {
      try {
        chmodSync(join(box.dir, name), 0o700);
      } catch {
        // Not made in this run.
      }
    }
    await dispose(box);
  }
});

test("File, Export Blueprint gives its Save dialog the title Export Blueprint", async () => {
  // The page hands the blueprint over as a download of a blob, and Chromium titles the Save
  // dialog with that blob's URL unless the app sets the dialog's options. A test cannot read a
  // native dialog, so it asks by LEMON_TEST_SAVE_DIALOG_LOG for the options the download item was
  // given: they are written to the file, and the download ends before a dialog opens.
  const box = makeBox();
  const log = join(box.tmp, "save-dialog.jsonl");
  try {
    const run = await launch(box, { env: { LEMON_TEST_SAVE_DIALOG_LOG: log } });
    const { page } = run;
    await page
      .getByRole("complementary", { name: "Project" })
      .getByRole("button", { name: "New Project" })
      .click();
    const dialog = page.getByRole("dialog", { name: "New Project" });
    await dialog.waitFor();
    await dialog.getByLabel("Name").fill("Export probe");
    await dialog.getByLabel("Goal").fill("Look at the dialog.");
    await dialog.getByRole("button", { name: "Create" }).click();
    await dialog.waitFor({ state: "detached" });
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Export Blueprint/ }).click();
    await waitFor(() => existsSync(log), "the options of the download");
    const given = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(given.length, 1, "one download");
    assert.equal(given[0].title, "Export Blueprint");
    assert.equal(given[0].filename, "Export-probe.blueprint.json", "the suggested name is kept");
    // The page gained nothing for this: the bridge still has its three members.
    assert.deepEqual(await page.evaluate(() => Object.keys(window.lemon).sort()), [
      "call",
      "info",
      "windowAction",
    ]);
    await run.close();
    await assertNothingRuns(box);
  } finally {
    await dispose(box);
  }
});
