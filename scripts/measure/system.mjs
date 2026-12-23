// What the measurement needs from the operating system: the machine, the commit and the memory
// of processes. It reads no environment variables into the report and prints no user names.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function run(command, args, timeout = 60000) {
  const done = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    timeout,
    windowsHide: true,
  });
  return done.status === 0 ? String(done.stdout).trim() : null;
}

/** scripts/env-report.mjs prints one JSON object about the machine. A failed probe is null. */
export function machine() {
  const text = run(process.execPath, ["scripts/env-report.mjs"]);
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** The commit of the code that was measured, and whether tracked files differ from it. */
export function commit() {
  const sha = run("git", ["rev-parse", "HEAD"]);
  const changed = run("git", ["status", "--porcelain", "--untracked-files=no"]);
  return { sha, dirty: changed === null ? null : changed.length > 0 };
}

/** Debug or release, from the path of the host program that was used. */
export function hostMode(path) {
  const parts = path.split(/[\\/]/).map((part) => part.toLowerCase());
  if (parts.includes("release")) return "release";
  if (parts.includes("debug")) return "debug";
  return "unknown";
}

/** Working set in bytes for each pid. A process that is gone is left out. */
export function workingSets(pids) {
  const list = [...new Set(pids)].filter((pid) => Number.isInteger(pid));
  if (!list.length) return new Map();
  const found = new Map();
  if (process.platform === "win32") {
    const text = run("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Get-Process -Id ${list.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { $_.Id.ToString() + ' ' + $_.WorkingSet64 }`,
    ]);
    for (const line of (text ?? "").split(/\r?\n/)) {
      const [pid, bytes] = line.trim().split(" ").map(Number);
      if (pid && Number.isFinite(bytes)) found.set(pid, bytes);
    }
  } else {
    const text = run("ps", ["-o", "pid=,rss=", "-p", list.join(",")]);
    for (const line of (text ?? "").split("\n")) {
      const [pid, kilobytes] = line.trim().split(/\s+/).map(Number);
      if (pid && Number.isFinite(kilobytes)) found.set(pid, kilobytes * 1024);
    }
  }
  return found;
}

export const megabytes = (bytes) => Number((bytes / 1024 / 1024).toFixed(1));
