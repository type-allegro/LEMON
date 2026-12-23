// Shared helper for the app tests: launches LEMON with Playwright's _electron.
// Every launch gets its own temporary folder. The data folder, the home folder and the
// temporary folder of the app all live inside it, so a test can prove that nothing is written
// anywhere else.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import electronPath from "electron";
import { _electron } from "playwright";
import { Client, scratch } from "../host.mjs";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const hostBinary =
  process.env.LEMON_TEST_HOST ||
  join(repoRoot, "target", "debug", process.platform === "win32" ? "lemon-host.exe" : "lemon-host");
export { electronPath };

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
 * give it a space and a non-ASCII character.
 */
export function makeBox({ dataName = "data" } = {}) {
  const dir = scratch("e2e");
  const data = join(dir, dataName);
  const box = {
    apps: new Map(),
    dir,
    data,
    dataName,
    home: join(dir, "home"),
    tmp: join(dir, "tmp"),
    host: join(data, "host"),
    // Playwright's own scratch folder of the app. Without a name it makes one in the temporary
    // folder of the machine, and a killed app leaves it there. It lies beside the box, because
    // tests check what the box itself holds; dispose removes it.
    artifacts: dir + "-playwright",
  };
  for (const folder of [box.home, box.tmp, box.artifacts]) mkdirSync(folder, { recursive: true });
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
  const run = spawnSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8" });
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
export function hostProcesses(box, command, program = "lemon-host") {
  return findProcesses(program, " " + command + " --root " + box.host);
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
  const main = processTable().find((p) => p.ppid === shell && /electron.exe$/i.test(p.exe));
  return main ? main.pid : shell;
}

/**
 * The top-level windows owned by the given processes: [{ pid, visible, name }]. Windows only.
 * A console window belongs to the console host (conhost.exe), a child of the program that has the
 * console, so pass its children too.
 */
export function windowsOf(pids) {
  const script =
    "Add-Type -Namespace Lemon -Name Win -MemberDefinition '" +
    "public delegate bool Visit(IntPtr w, IntPtr l);" +
    '[DllImport("user32.dll")] public static extern bool EnumWindows(Visit v, IntPtr l);' +
    '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w, out uint p);' +
    '[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr w);' +
    '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr w, System.Text.StringBuilder b, int n);' +
    "'; " +
    "$wanted = @(" +
    pids.map(Number).join(",") +
    "); $found = New-Object System.Collections.ArrayList; " +
    "$visit = [Lemon.Win+Visit]{ param($w, $l) $p = [uint32]0; " +
    "[void][Lemon.Win]::GetWindowThreadProcessId($w, [ref]$p); " +
    "if ($wanted -contains [int]$p) { $b = New-Object System.Text.StringBuilder 256; " +
    "[void][Lemon.Win]::GetClassName($w, $b, 256); " +
    "[void]$found.Add(@{ pid = [int]$p; visible = [Lemon.Win]::IsWindowVisible($w); name = $b.ToString() }) }; " +
    "$true }; [void][Lemon.Win]::EnumWindows($visit, [IntPtr]::Zero); " +
    "ConvertTo-Json -Compress -InputObject @($found)";
  const run = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
  });
  try {
    return JSON.parse(run.stdout || "[]");
  } catch {
    throw new Error("The window list could not be read: " + (run.stderr || run.stdout));
  }
}

/**
 * The name of the named pipe of a root on Windows, derived as the host does it
 * (pipe_name in host/src/transport.rs): "LEMON-" and the first 32 hex digits of the SHA-256 of the
 * lower-cased canonical path, which Rust spells with the \\?\ prefix.
 */
export function pipeName(root) {
  const real = realpathSync.native(root).replace(/^\\\\\?\\/, "");
  const key = createHash("sha256")
    .update("\\\\?\\" + real.toLowerCase(), "utf8")
    .digest("hex");
  return "LEMON-" + key.slice(0, 32);
}
/** Whether the named pipe exists. Listing \\.\pipe\ never connects to a pipe, a stat would. */
export function pipeExists(name) {
  return readdirSync("\\\\.\\pipe\\").includes(name);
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
          USERPROFILE: box.dir,
          APPDATA: join(box.home, "AppData", "Roaming"),
          LOCALAPPDATA: join(box.home, "AppData", "Local"),
          TEMP: box.tmp,
          TMP: box.tmp,
        }
      : {
          HOME: box.home,
          XDG_CONFIG_HOME: join(box.home, ".config"),
          XDG_CACHE_HOME: join(box.home, ".cache"),
          XDG_DATA_HOME: join(box.home, ".local", "share"),
          TMPDIR: box.tmp,
        };
  const base = { ...process.env };
  delete base.WAYLAND_DISPLAY;
  delete base.ELECTRON_RUN_AS_NODE;
  delete base.LEMON_OS_SANDBOX;
  delete base.LEMON_DATA_DIR;
  delete base.LEMON_HOST_BIN;
  return {
    ...base,
    ...isolated,
    ...(linux ? { ELECTRON_OZONE_PLATFORM_HINT: "x11" } : {}),
    ...(off ? { LEMON_OS_SANDBOX: "off" } : {}),
    LEMON_DATA_DIR: box.data,
    LEMON_HOST_BIN: hostBinary,
    // No app test calls a model: a claude or codex task ends at once as spawnFailed.
    LEMON_EXTERNAL_PROVIDERS: "off",
    ...env,
  };
}
function appArgs() {
  const off = sandboxUnavailable();
  const linux = process.platform === "linux";
  return [...(off ? ["--no-sandbox"] : []), ...(linux ? ["--ozone-platform=x11"] : []), repoRoot];
}

/**
 * Waits until the status bar of the app's page says Connected. From the moment the bar exists it
 * keeps in `window.__startTimeline` what the bar and the New Project buttons said, and when: the
 * report of a start that went wrong reads it.
 */
export async function connected(page, timeout = 30000) {
  // The window starts on an empty document that the app's page replaces.
  await page.locator("footer.statusbar").waitFor({ state: "attached", timeout });
  await page.evaluate(() => {
    if (window.__startTimeline) return;
    const timeline = (window.__startTimeline = []);
    let last = "";
    const sample = () => {
      const status = document.querySelector("footer.statusbar")?.textContent ?? "(no status bar)";
      const buttons = [...document.querySelectorAll('button[aria-label="New Project"]')]
        .map((b) => b.getAttribute("aria-disabled") ?? "on")
        .join("/");
      const now = status + " | New Project " + (buttons || "(none)");
      if (now === last) return;
      last = now;
      timeline.push(Math.round(performance.now()) + " " + now);
      if (timeline.length > 60) timeline.shift();
    };
    new MutationObserver(sample).observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-disabled"],
    });
    sample();
  });
  await page.waitForFunction(
    () => document.querySelector("footer.statusbar")?.textContent?.includes("Connected"),
    undefined,
    { timeout },
  );
}

/** Launch the app on a box. Resolves { app, page, box, close }. */
export async function launch(box, { env = {}, ready = true, cwd = repoRoot } = {}) {
  const off = sandboxUnavailable();
  const app = await _electron.launch({
    executablePath: electronPath,
    args: appArgs(),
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
    if (ready) await connected(page);
  } catch (error) {
    await stop(app, child);
    throw error;
  }
  return {
    app,
    page,
    box,
    close: () => stop(app, child),
  };
}

/**
 * Start a second app on the same box the way a user double-clicking the icon would, and wait for
 * it to end. Resolves its exit code and the time it lived.
 */
export async function launchSecond(box) {
  const started = Date.now();
  const child = spawn(electronPath, appArgs(), {
    cwd: repoRoot,
    env: appEnv(box),
    stdio: "ignore",
    windowsHide: true,
  });
  const exited = new Promise((done) =>
    child.once("exit", (code, signal) => done({ code, signal })),
  );
  try {
    const { code, signal } = await within(exited, 30000, "the second app to end");
    return { code, signal, ms: Date.now() - started };
  } catch (error) {
    killTree(child.pid);
    throw error;
  }
}

/** Close the app through the normal quit path. A hung app is killed. */
async function stop(app, child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once("exit", done));
  const quit = app.close().catch(() => {});
  try {
    await within(Promise.all([quit, gone]), 20000, "the app to quit");
  } catch {
    killTree(child.pid);
    await gone;
  }
}

/** End a process and everything it started. On Windows the app runs under a cmd.exe wrapper. */
function killTree(pid) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    kill(pid);
  }
}

function kill(pid) {
  try {
    // On Windows every signal ends the process at once.
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/** Close any app still open in a box, stop any host left, then delete the box. */
export async function dispose(box) {
  await Promise.all([...box.apps].map(([app, child]) => stop(app, child)));
  if (hostProcesses(box, "serve", "").length) {
    const client = new Client(box.host);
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
  for (const { pid } of findProcesses(box.dir)) kill(pid);
  // A process that has just ended may still hold a file for a moment on Windows.
  for (const folder of [box.dir, box.artifacts]) {
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}

/** Run a test body against a fresh app and clean up whatever it leaves. */
export async function withApp(body, options) {
  const box = makeBox(options);
  let running;
  try {
    running = await launch(box, options);
    return await body(running);
  } finally {
    if (running) await running.close();
    await dispose(box);
  }
}

/** One bridge call from the page. Resolves the reply envelope the preload returns. */
export function call(page, method, params = {}, options) {
  return page.evaluate(([m, p, o]) => window.lemon.call(m, p, o), [method, params, options]);
}
/** The result of a bridge call that must succeed. */
export async function result(page, method, params = {}, options) {
  const reply = await call(page, method, params, options);
  if (!reply.ok)
    throw new Error(method + " was refused: " + reply.error.kind + " " + reply.error.message);
  return reply.result;
}
/** The status bar text of the app page. */
export function statusText(page) {
  return page.locator("footer.statusbar").innerText();
}
