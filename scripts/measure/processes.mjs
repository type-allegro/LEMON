// Finding the processes a measurement started: by a folder name that is unique to the run (the data
// folder of a window or of a host), never by a program name. Who ends one takes its `process`, a name
// that no other one gets (tests/win/processes.mjs).
import { spawnSync } from "node:child_process";
import { processes } from "../../tests/win/processes.mjs";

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

/**
 * Every process of this machine, as listProcesses gives it and with its name `process`, while the event
 * loop runs on.
 */
export const listProcessesAsync = async () =>
  (await processes()).map(({ parent, ...one }) => ({ ...one, ppid: parent }));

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
