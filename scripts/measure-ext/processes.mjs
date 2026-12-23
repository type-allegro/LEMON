// Finding and killing processes, per platform. Only processes a measurement started are touched:
// they are found by a folder name that is unique to the run (the user data folder of a VS Code
// window, the root of a host), never by a program name.
//
// A listing on Windows is a PowerShell child: about 0.8 s on an idle desktop, seconds under load.
// So killWindow lists and kills without holding the caller's event loop (the N5 harness records hook
// events while it kills the window), it lists once after the kill instead of three times, and a
// caller that must kill at a moment of its own finds the window beforehand (windowTops).
import { execFile, spawn, spawnSync } from "node:child_process";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The program and arguments that print every process as `pid ppid command` lines. */
function lister() {
  if (process.platform === "win32") {
    const script =
      "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.CommandLine }";
    return ["powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script]];
  }
  return ["ps", ["-eo", "pid=,ppid=,args="]];
}

/** Every process of this machine: { pid, ppid, command }. Holds this process until it is read. */
export function listProcesses() {
  const [command, args] = lister();
  const out = spawnSync(command, args, {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  return parse(out.stdout ?? "");
}

/** Every process of this machine, as listProcesses gives it, while the event loop runs on. */
export function listProcessesAsync() {
  const [command, args] = lister();
  return new Promise((done) => {
    execFile(
      command,
      args,
      { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
      (_error, stdout) => done(parse(stdout ?? "")),
    );
  });
}

/** `pid ppid command` lines: PowerShell ends them with CRLF, ps with LF. */
export function parse(text) {
  const list = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s?(.*)$/.exec(line);
    if (m) list.push({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] ?? "" });
  }
  return list;
}

/** The processes whose command line contains `needle`, without this process and its parent. */
export function withNeedle(needle, list = listProcesses()) {
  return list.filter(
    (p) => p.command.includes(needle) && p.pid !== process.pid && p.pid !== process.ppid,
  );
}

/** `pid` and everything below it, parents first. */
export function treeOf(pid, list = listProcesses()) {
  const out = [];
  const queue = [pid];
  while (queue.length > 0) {
    const next = queue.shift();
    out.push(next);
    for (const p of list) if (p.ppid === next && !out.includes(p.pid)) queue.push(p.pid);
  }
  return out;
}

/** The processes of `found` whose parent is not one of them: the tops of the trees. */
export function roots(found) {
  const pids = new Set(found.map((p) => p.pid));
  return found.filter((p) => !pids.has(p.ppid));
}

export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/**
 * SIGKILL of a whole process tree: on Windows `taskkill /T /F`, elsewhere the root and every
 * descendant found beforehand, all at once, so that nothing gets a chance to flush or to exit
 * cleanly. Returns the process IDs it killed.
 */
export function killTree(pid, list = listProcesses()) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return [pid];
  }
  const pids = treeOf(pid, list);
  for (const p of pids) {
    try {
      process.kill(p, "SIGKILL");
    } catch {}
  }
  return pids;
}

/** SIGKILL of one process (`taskkill /F` on Windows). */
export function killProcess(pid) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {}
}

/** Freezes a process (Linux and macOS only): it keeps its files and does no work. */
export function freeze(pid) {
  if (process.platform === "win32") return false;
  process.kill(pid, "SIGSTOP");
  return true;
}

/** killTree, waiting for taskkill on Windows without holding this process. */
function killTreeAsync(pid, list) {
  if (process.platform !== "win32") return Promise.resolve(killTree(pid, list));
  return new Promise((done) => {
    const child = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", () => done([pid]));
    child.once("close", () => done([pid]));
  });
}

/**
 * The tops of the process trees of the VS Code window whose command line names `needle`, for a
 * later killWindow. They name the window's processes for as long as the window runs: a process ID
 * comes back once its process has ended.
 */
export async function windowTops(needle) {
  return roots(withNeedle(needle, await listProcessesAsync()));
}

/**
 * SIGKILL of every VS Code process tree whose command line names `needle`, while the caller's event
 * loop keeps running. `known` are the tops of a window that still runs (windowTops): on Windows they
 * are killed at once, without a listing first (taskkill finds what is below them itself); without
 * them, and where the descendants must be known beforehand, one listing finds the trees. One listing
 * after the kill shows that none of their processes is left; a process that started during the kill
 * is killed and listed for again, for up to 10 s. `killedMs` is when the trees were ended.
 */
export async function killWindow(needle, known = null) {
  const started = Date.now();
  const list = known && process.platform === "win32" ? null : await listProcessesAsync();
  const tops = list ? roots(withNeedle(needle, list)) : known;
  const killed = (await Promise.all(tops.map((top) => killTreeAsync(top.pid, list)))).flat();
  const killedMs = Date.now() - started;
  let left = [];
  if (tops.length > 0) {
    const end = Date.now() + 10_000;
    for (;;) {
      left = withNeedle(needle, await listProcessesAsync());
      if (left.length === 0 || Date.now() >= end) break;
      await Promise.all(roots(left).map((p) => killTreeAsync(p.pid)));
      await sleep(100);
    }
  }
  return { tops: tops.length, processes: killed.length, left: left.length, killedMs };
}
