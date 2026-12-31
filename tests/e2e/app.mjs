// Starts the real window program with Playwright. Every test has a folder of its own that holds the
// data folder, the home folder and the temporary folder of the app, so a test can show that nothing
// is written anywhere else.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import electronPath from "electron";
import { _electron } from "playwright";
import { Client, binary, scratch } from "../host.mjs";
import { below, end, endBelow, processes } from "../win/processes.mjs";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** A packaged program to test instead of Electron with this checkout. */
const packaged = process.env.LEMONADE_TEST_APP;
export const program = packaged ? resolve(packaged) : electronPath;
export const hostBinary = binary;
/** The files whose processes a run must not leave behind. */
export const programs = [
  // The package for Linux starts its program through a script.
  packaged && process.platform === "linux" ? join(dirname(program), "lemonade-bin") : program,
  hostBinary,
];

/** Whether the operating system sandbox is unavailable. run.mjs decides once and passes it on. */
export function sandboxUnavailable() {
  const decided = process.env.LEMON_E2E_SANDBOX;
  if (decided) return decided === "off";
  return process.platform === "linux" && !userNamespaces();
}
export function userNamespaces() {
  const probe = spawnSync("unshare", ["--user", "--map-root-user", "true"], { stdio: "ignore" });
  return probe.status === 0;
}

/**
 * A temporary folder for one test. dataName is the name of the data folder inside it: a test may
 * give it a space and a non-ASCII character. settings is what the window kept: the first setup is
 * over unless a test says otherwise, null is a computer that never had LEMON. screens are those the
 * tests look at, the map and the workbench; null leaves the choice to the app, as for a person who
 * never chose (docs/canvas-timeline.md section 2). env is that of the launch: only Linux takes the
 * language of the system from it, elsewhere the settings name it.
 */
export function makeBox({
  dataName = "data",
  settings = { setup: true },
  screens = { lite: "map", pro: "workbench" },
  env = {},
} = {}) {
  // The run knows by it what is its own (run.mjs).
  const dir = scratch("e2e" + (process.env.LEMON_E2E_RUN ?? ""));
  const data = join(dir, dataName);
  const box = {
    apps: new Map(),
    dir,
    root: data,
    home: join(dir, "home"),
    // What the app takes for the home folder of the person: see appEnv.
    person: process.platform === "win32" ? dir : join(dir, "home"),
    tmp: join(dir, "tmp"),
    // Playwright's own scratch folder of the app. Without a name it makes one in the temporary
    // folder of the machine, and a killed app leaves it there. It lies beside the box, because
    // tests check what the box itself holds; dispose removes it.
    artifacts: dir + "-playwright",
  };
  for (const folder of [box.home, box.tmp, box.artifacts]) mkdirSync(folder, { recursive: true });
  if (settings) {
    mkdirSync(join(data, "app"), { recursive: true, mode: 0o700 });
    const language = env.LANGUAGE ?? "en";
    const said = screens ? { screens, ...settings } : settings;
    const kept = process.platform === "linux" ? said : { language, ...said };
    writeFileSync(join(data, "app", "settings.json"), JSON.stringify(kept));
  }
  return box;
}

/** Everything under a folder, as relative paths with "/" on every system. */
export function listAll(folder, base = folder) {
  const found = [];
  if (!existsSync(folder)) return found;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    found.push(
      path
        .slice(base.length + 1)
        .split(sep)
        .join("/"),
    );
    if (entry.isDirectory()) found.push(...listAll(path, base));
  }
  return found;
}

/**
 * Every process of the machine: { pid, ppid, exe, line }. exe is the path of the program when the
 * system tells it. On Windows the list comes from CIM as UTF-8 JSON: the console code page would
 * turn a non-ASCII folder name into question marks.
 */
export function processTable() {
  if (process.platform === "win32") {
    const run = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
          "ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | ForEach-Object { " +
          "@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; " +
          "exe = $_.ExecutablePath; line = $_.CommandLine } })",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    try {
      return JSON.parse(run.stdout).map((p) => ({
        pid: p.pid,
        ppid: p.ppid,
        exe: p.exe ?? "",
        line: p.line ?? "",
      }));
    } catch {
      throw new Error("The process list could not be read: " + (run.stderr || run.error));
    }
  }
  // A Mac writes the letters of other languages in a notation of its own, unless it is told that they
  // are UTF-8. The name it has for that means nothing on Linux.
  const env = { ...process.env };
  if (process.platform === "darwin") {
    env.LC_CTYPE = "UTF-8";
    delete env.LC_ALL;
  }
  const run = spawnSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8", env });
  return (run.stdout || "")
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), exe: "", line: m[3] }));
}

/**
 * The same text on every system. Windows quotes an argument with a space in it, so the folder of
 * a host with a space in its path appears as "C:\a b\host" in its command line, and Windows paths
 * do not care about case. Unix shows the arguments as they are.
 */
function plain(text) {
  return process.platform === "win32" ? text.replaceAll('"', "").toLowerCase() : text;
}

/** Processes whose command line contains every fragment. */
export function findProcesses(...fragments) {
  const wanted = fragments.map(plain);
  return processTable()
    .filter((p) => p.pid !== process.pid && wanted.every((part) => plain(p.line).includes(part)))
    .map(({ pid, ppid, line }) => ({ pid, ppid, line }));
}
/**
 * The processes of one data folder: command is "serve" or "client". program is a part of the
 * command line that names the program. "" accepts any program, as a stand-in for the host needs.
 */
export function hostProcesses(box, command, program = "lemonade-host") {
  return findProcesses(program, " " + command + " --root " + box.root);
}
/** Every process of the machine that was started from the given program file. */
export function runningProgram(file) {
  const wanted = plain(file);
  return processTable().filter(
    (p) =>
      (p.exe && plain(p.exe) === wanted) ||
      plain(p.line) === wanted ||
      plain(p.line).startsWith(wanted + " "),
  );
}

/**
 * The process id of the Electron main process of a launched app. On Windows Playwright starts
 * the app through cmd.exe, so app.process() is the shell that waits for it, not the app.
 */
export function mainPid(app) {
  const shell = app.process().pid;
  if (process.platform !== "win32") return shell;
  const main = processTable().find((p) => p.ppid === shell && plain(p.exe) === plain(program));
  return main ? main.pid : shell;
}

/** Resolve with the promise, or reject after ms. The timer never outlives the promise. */
export async function within(promise, ms, what) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Timed out waiting for " + what)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function waitFor(check, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error("Timed out waiting for " + what);
    await delay(50);
  }
}

/**
 * The environment of an app of this box: the profile, the temporary folder and the data folder
 * are inside the box. On Windows the profile folder is the box itself, so the data folder is
 * inside the profile the app sees (the host refuses a root outside of it).
 */
export function appEnv(box, env = {}) {
  const off = sandboxUnavailable();
  const linux = process.platform === "linux";
  const isolated =
    process.platform === "win32"
      ? {
          USERPROFILE: box.person,
          // Whoever runs the tests may have it set, and the host takes it first.
          HOME: box.person,
          APPDATA: join(box.home, "AppData", "Roaming"),
          LOCALAPPDATA: join(box.home, "AppData", "Local"),
          TEMP: box.tmp,
          TMP: box.tmp,
        }
      : {
          HOME: box.person,
          XDG_CONFIG_HOME: join(box.home, ".config"),
          XDG_CACHE_HOME: join(box.home, ".cache"),
          XDG_DATA_HOME: join(box.home, ".local", "share"),
          TMPDIR: box.tmp,
        };
  // The window speaks the language of the system: English here, whatever this computer has. The
  // settings of makeBox say it where no variable does.
  const base = { ...process.env, LANGUAGE: "en", LANG: "C.UTF-8", LC_ALL: "C.UTF-8" };
  delete base.WAYLAND_DISPLAY;
  // Nothing of the person is looked at or told: not the settings folders of their agents, and no
  // notification reaches their desktop.
  delete base.CLAUDE_CONFIG_DIR;
  delete base.CODEX_HOME;
  if (linux) {
    base.DBUS_SESSION_BUS_ADDRESS = "disabled:";
    // A window that a hook starts gets no Ozone switch, and takes the system of the session.
    base.XDG_SESSION_TYPE = "x11";
  }
  delete base.ELECTRON_RUN_AS_NODE;
  delete base.LEMONADE_OS_SANDBOX;
  delete base.LEMONADE_ROOT;
  delete base.LEMONADE_HOST_BIN;
  return {
    ...base,
    ...isolated,
    ...(linux ? { ELECTRON_OZONE_PLATFORM_HINT: "x11" } : {}),
    ...(off ? { LEMONADE_OS_SANDBOX: "off" } : {}),
    LEMONADE_ROOT: box.root,
    ...(packaged ? {} : { LEMONADE_HOST_BIN: hostBinary }),
    // No app test calls a model: a claude or codex task ends at once as spawnFailed.
    LEMON_EXTERNAL_PROVIDERS: "off",
    ...env,
  };
}
function appArgs() {
  const off = sandboxUnavailable();
  const linux = process.platform === "linux";
  return [
    ...(off ? ["--no-sandbox"] : []),
    ...(linux ? ["--ozone-platform=x11"] : []),
    ...(packaged ? [] : [repoRoot]),
  ];
}

/** Waits until the page shows this state of its host. */
export const hostIs = (page, state, timeout = 30000) =>
  page.locator('.window[data-host="' + state + '"]').waitFor({ timeout });

/** Launch the app on a box. Resolves { app, page, box, close }. */
export async function launch(box, { env = {}, ready = true, cwd = repoRoot, words = [] } = {}) {
  const off = sandboxUnavailable();
  const app = await _electron.launch({
    executablePath: program,
    args: [...appArgs(), ...words],
    cwd,
    chromiumSandbox: !off,
    timeout: 30000,
    artifactsDir: box.artifacts,
    env: appEnv(box, env),
  });
  const child = app.process();
  box.apps.set(app, child);
  child.once("exit", () => box.apps.delete(app));
  let page;
  try {
    page = await app.firstWindow({ timeout: 30000 });
    // The page behaves as a focused one also when its window is not in front. Other programs,
    // and the windows of tests that run beside this one on the same desktop, take the foreground
    // at any moment, and a page that believes it lost the focus drops the keys it is sent.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp.detach();
    if (ready) await hostIs(page, "ready");
  } catch (error) {
    await stop(app, child, box);
    throw error;
  }
  return {
    app,
    page,
    box,
    close: () => stop(app, child, box),
  };
}

/**
 * Start a second app on the same box the way a user double-clicking the icon would, or with more
 * words behind it as a hook and an uninstaller do, and wait for it to end. Resolves its exit code,
 * what it printed and the time it lived.
 */
export async function launchSecond(box, words = [], env = {}) {
  const started = Date.now();
  const child = spawn(program, [...appArgs(), ...words], {
    cwd: repoRoot,
    env: appEnv(box, env),
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  const by = Date.now();
  let out = "";
  child.stdout.on("data", (data) => (out += data));
  const exited = new Promise((done) =>
    child.once("close", (code, signal) => done({ code, signal })),
  );
  try {
    const { code, signal } = await within(exited, 30000, "the second app to end");
    // On Windows Electron prints an empty line of its own before it starts any app.
    if (process.platform === "win32") out = out.replace(/^\r\n/, "");
    return { code, signal, out, ms: Date.now() - started };
  } catch (error) {
    await endBelow(child.pid, { by, itself: true });
    throw error;
  }
}

/**
 * Prints what tells why a program did not end: the last lines of both logs, and which processes of this
 * box and this checkout still run. `child` is the one the test started.
 */
export async function tellsWhatRuns(box, child) {
  for (const name of ["window.log", "host.log"]) {
    const file = join(box.root, "logs", name);
    const lines = existsSync(file)
      ? readFileSync(file, "utf8").trimEnd().split("\n").slice(-20)
      : [];
    console.error(`e2e: ${name}${lines.length ? "" : " says nothing"}`);
    for (const line of lines) console.error("  " + line);
  }
  const all = await processes();
  const under = new Set(await below([child.pid]));
  const [folder, checkout, app] = [box.dir, repoRoot, program].map(plain);
  const ours = all.filter(({ process: id, command }) => {
    const line = plain(command);
    return (
      under.has(id) || line.includes(folder) || (line.includes(app) && line.includes(checkout))
    );
  });
  console.error(`e2e: started as ${child.pid}, exit code ${child.exitCode}. What still runs:`);
  for (const { pid, parent, made, command } of ours) {
    const age = Math.round((Date.now() - made) / 1000);
    console.error(`  ${pid} < ${parent}, ${age} s: ${command.slice(0, 300)}`);
  }
}

/** Close the app through the normal quit path. A hung app is killed. */
async function stop(app, child, box) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once("exit", done));
  // Playwright's own promise waits for the end of the output too, which a played host keeps open on
  // Windows: Node hands its children every handle it has.
  void app.close().catch(() => {});
  try {
    await within(gone, 20000, "the app to quit");
  } catch {
    // The test goes on, so its log has to tell what stood still.
    console.error("e2e: the app did not quit within 20 s and is killed.");
    await tellsWhatRuns(box, child);
    // On Windows the app runs under a cmd.exe wrapper. Node still holds it, and with it its number.
    await endBelow(child.pid, { itself: true });
    await gone;
  }
}

/** Close any app still open in a box, stop any host left, then delete the box. */
export async function dispose(box) {
  await Promise.all([...box.apps].map(([app, child]) => stop(app, child, box)));
  if (hostProcesses(box, "serve", "").length) {
    const client = new Client(box.root);
    try {
      await client.rpc("shutdown");
    } catch {
      // The host may already be gone. The kill below covers the rest.
    }
    await client.close();
    await delay(300);
  }
  // Whatever still has this box in its command line: hosts, bridge children and, after a crash,
  // the helper processes of the app.
  const named = plain(box.dir);
  for (const one of await processes())
    if (plain(one.command).includes(named)) await end(one.process);
  // A process that has just ended may still hold a file for a moment on Windows.
  for (const folder of [box.dir, box.artifacts]) {
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}

/** What LEMON itself noted in this box, for a test that failed: its folder goes with the box. */
export function showLogs(box) {
  for (const name of ["window.log", "host.log"]) {
    const path = join(box.root, "logs", name);
    if (!existsSync(path)) continue;
    const lines = readFileSync(path, "utf8").trimEnd().split("\n");
    console.error([`--- ${name}`, ...lines.slice(-40)].join("\n"));
  }
}

/** Run a test body against a fresh app and clean up whatever it leaves. */
export async function withApp(body, options) {
  const box = makeBox(options);
  let running;
  try {
    running = await launch(box, options);
    const child = running.app.process();
    child.once("exit", (code, signal) => (box.left = `${code} ${signal ?? ""}`.trim()));
    return await body(running);
  } catch (error) {
    if (box.left) console.error(`The program had ended by itself: ${box.left}`);
    showLogs(box);
    throw error;
  } finally {
    if (running) await running.close();
    await dispose(box);
  }
}

/** One bridge call from the page. Resolves the reply envelope the preload returns. */
/**
 * A place for the window inside the screen, as large as the screen of this computer lets it be: a Mac
 * moves a window that opens with a part of it beyond the screen.
 */
export async function placeOnScreen(app) {
  const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  return {
    x: area.x + 20,
    y: area.y + 10,
    width: Math.min(1000, area.width - 40),
    height: Math.min(700, area.height - 20),
  };
}

export function call(page, method, params = {}) {
  return page.evaluate(([m, p]) => window.lemonade.call(m, p), [method, params]);
}
/** One action of the page. Resolves the reply envelope. */
export function act(page, action) {
  return page.evaluate((a) => window.lemonade.act(a), action);
}
/** The result of a bridge call that must succeed. */
export async function result(page, method, params = {}) {
  const reply = await call(page, method, params);
  if (!reply.ok)
    throw new Error(method + " was refused: " + reply.error.kind + " " + reply.error.message);
  return reply.result;
}
