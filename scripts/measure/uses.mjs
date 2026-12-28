// What processes use: the seconds of processor time since they began, and the memory that is theirs
// (docs/desktop.md chapter 17, the idle hour).
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const run = (command, args) =>
  new Promise((done) =>
    execFile(command, args, { encoding: "utf8", windowsHide: true }, (_error, out) =>
      done(out ?? ""),
    ),
  );

/** Of Linux: how many ticks of its clock are a second. */
let ticks = 0;
function onLinux(pid) {
  ticks ||= Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }));
  try {
    // The name of the program stands in brackets and can have spaces. The state follows it.
    const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    // Its own time, and that of the programs it ran and that have ended.
    const [own, system, ended, endedSystem] = fields.slice(11, 15).map(Number);
    // Not the pages of files, such as the program itself: the system takes and drops them as it
    // likes. What it pushed out to the disk is still theirs, and memory that processes share counts
    // for each of them by its share.
    const memory = readFileSync("/proc/" + pid + "/smaps_rollup", "utf8");
    const kilobytes = (name) =>
      Number(new RegExp("^" + name + ":\\s+(\\d+)", "m").exec(memory)?.[1] ?? 0);
    return {
      seconds: (own + system + ended + endedSystem) / ticks,
      megabytes: (kilobytes("Pss") - kilobytes("Pss_File") + kilobytes("SwapPss")) / 1024,
    };
  } catch {
    // It ended between the listing and this look.
    return null;
  }
}

/** `1-02:03:04.56` of ps, in seconds. */
function secondsOf(time) {
  const [clock, days = "0"] = time.split("-").reverse();
  return clock.split(":").reduce((sum, part) => sum * 60 + Number(part), Number(days) * 24);
}
async function onMac(pids) {
  const found = new Map();
  const out = await run("ps", ["-o", "pid=,time=,rss=", "-p", pids.join(",")]);
  for (const line of out.split("\n")) {
    const [pid, time, kilobytes] = line.trim().split(/\s+/);
    if (kilobytes)
      found.set(Number(pid), { seconds: secondsOf(time), megabytes: Number(kilobytes) / 1024 });
  }
  return found;
}

async function onWindows(pids) {
  const found = new Map();
  const which = pids.map((pid) => "ProcessId=" + pid).join(" OR ");
  const script =
    'Get-CimInstance Win32_Process -Filter "' +
    which +
    "\" | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, ($_.KernelModeTime + $_.UserModeTime), $_.PrivatePageCount }";
  const out = await run("powershell.exe", [
    ...["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
  ]);
  for (const line of out.split(/\r?\n/)) {
    const [pid, hundreds, bytes] = line.trim().split(" ").map(Number);
    if (bytes) found.set(pid, { seconds: hundreds / 1e7, megabytes: bytes / 2 ** 20 });
  }
  return found;
}

/** `{ seconds, megabytes }` of each of these processes that is there, by its ID. */
export async function usesOf(pids) {
  if (pids.length === 0) return new Map();
  if (process.platform === "win32") return onWindows(pids);
  if (process.platform === "darwin") return onMac(pids);
  return new Map(pids.map((pid) => [pid, onLinux(pid)]).filter(([, use]) => use !== null));
}
