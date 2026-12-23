// The shared app-server daemon of codex in a real run (docs/extension.md section 11.6): the terminal
// codex that LEMON attaches to starts it, copies its package (about 400 MB) into the person's
// CODEX_HOME and leaves it running. The run may leave neither. What was there before is written into
// a marker file next to the evidence before that codex starts; afterwards the daemon is stopped and
// its two folders are removed, only when they were not there before. A run that was killed in between
// is cleaned up by the next start of the runner, from the same marker.
//
// The person's own codex is never stopped: only a process that was not there before the run and runs
// the installed daemon package is, and when another codex may have joined the daemon nothing is
// touched and the run fails. The daemon is never updated (codex app-server daemon stop only).
"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MARKER = ".codex-daemon.json";

const markerIn = (out) => path.join(out, MARKER);

/** What the first codex that uses the daemon makes in CODEX_HOME. */
const foldersOf = (codexHome) =>
  ["packages", "app-server-control"].map((n) => path.join(codexHome, n));

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Every running codex program of this machine that may be read: { pid, start, exe, args, cwd }. */
function codexProcesses(proc = "/proc") {
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(proc).filter((n) => /^\d+$/.test(n));
  } catch {
    return out;
  }
  for (const name of names) {
    try {
      const exe = fs.readlinkSync(path.join(proc, name, "exe")).replace(/ \(deleted\)$/, "");
      if (!/^codex/.test(path.basename(exe))) continue;
      const stat = fs.readFileSync(path.join(proc, name, "stat"), "utf8");
      // The fields after the name, which may hold spaces: the start time is field 22 of the line.
      const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
      const args = fs
        .readFileSync(path.join(proc, name, "cmdline"), "utf8")
        .split("\0")
        .slice(1, -1);
      const cwd = fs.readlinkSync(path.join(proc, name, "cwd"));
      out.push({ pid: Number(name), start, exe, args, cwd });
    } catch {
      // It ended, or belongs to another user.
    }
  }
  return out;
}

const same = (a, b) => a.pid === b.pid && a.start === b.start;
const inside = (file, folder) => file === folder || file.startsWith(folder + path.sep);

/**
 * Which of the running codex programs came with the run: the daemon (the installed package) and
 * the programs that may have joined it. A codex with --no-daemon, a private app-server and codex exec
 * do not use the daemon; those started in the run's own folder are the run's.
 */
function sinceMarker(before, running) {
  const [packages] = before.folders.map((f) => f.path);
  const fresh = running.filter((p) => !before.processes.some((q) => same(p, q)));
  const daemon = fresh.filter((p) => inside(p.exe, packages));
  const joined = fresh.filter(
    (p) =>
      !daemon.includes(p) &&
      !inside(p.cwd, before.run) &&
      !p.args.includes("--no-daemon") &&
      !["app-server", "exec"].some((word) => p.args.includes(word)),
  );
  return { daemon, joined, gone: before.processes.filter((q) => !running.some((p) => same(p, q))) };
}

/** Writes what is there before the codex that starts the daemon does. An older marker stays. */
function markDaemon({ out, codexHome, run }) {
  const marker = markerIn(out);
  if (fs.existsSync(marker))
    throw new Error(`${marker} is left from a run that was not cleaned up.`);
  fs.mkdirSync(out, { recursive: true });
  const before = {
    at: new Date().toISOString(),
    run,
    folders: foldersOf(codexHome).map((p) => ({ path: p, existed: fs.existsSync(p) })),
    processes: codexProcesses().map(({ pid, start }) => ({ pid, start })),
  };
  fs.writeFileSync(marker, JSON.stringify(before, null, 2) + "\n");
  return before;
}

/**
 * Stops the daemon the marked run started and removes its folders. Synchronous, so that it also runs
 * on the way out of the runner. Returns whether nothing of the run is left; without a marker there is
 * nothing to do. The marker goes last.
 */
function removeDaemon({ out, codex = "codex", log = () => undefined, running = codexProcesses }) {
  const marker = markerIn(out);
  if (!fs.existsSync(marker)) return true;
  const before = JSON.parse(fs.readFileSync(marker, "utf8"));
  const done = (words) => {
    fs.rmSync(marker, { force: true });
    log(`codex daemon: ${words}`);
    return true;
  };
  const left = (words) => {
    log(`codex daemon: LEFT AS IT IS: ${words} (${marker} stays for the next start)`);
    return false;
  };
  const others = ({ gone }) =>
    gone.length === 0
      ? `the ${before.processes.length} codex process(es) from before still run`
      : `ended since by themselves: ${gone.map((p) => p.pid).join(", ")}`;
  if (before.folders.some((f) => f.existed))
    return done("its folders were there before the run, so nothing was stopped or removed");
  let now = sinceMarker(before, running());
  const made = () => before.folders.filter((f) => fs.existsSync(f.path)).map((f) => f.path);
  if (made().length === 0 && now.daemon.length === 0)
    return done(`none was started; ${others(now)}`);
  if (now.joined.length > 0)
    return left(`another codex may use it: ${now.joined.map((p) => p.pid).join(", ")}`);
  const stop = spawnSync(codex, ["app-server", "daemon", "stop"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  log(
    `codex daemon: codex app-server daemon stop ended with ${stop.status ?? stop.error?.message ?? stop.signal}: ${String(
      stop.stdout ?? "",
    )
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 200)}`,
  );
  for (let i = 0; i < 40 && (now = sinceMarker(before, running())).daemon.length > 0; i += 1) {
    // It is the package of this run that still runs: ask it to end after five seconds.
    if (i === 20) for (const p of now.daemon) process.kill(p.pid, "SIGTERM");
    pause(250);
  }
  if (stop.status !== 0 && now.daemon.length === 0 && made().some((f) => f.endsWith("control")))
    return left("codex could not stop it");
  if (now.daemon.length > 0)
    return left(`it did not end: ${now.daemon.map((p) => p.pid).join(", ")}`);
  const removed = made();
  for (const folder of removed) fs.rmSync(folder, { recursive: true, force: true });
  if (made().length > 0) return left(`not removed: ${made().join(", ")}`);
  return done(`stopped, removed ${removed.join(" and ")}; ${others(now)}`);
}

module.exports = { codexProcesses, markDaemon, markerIn, removeDaemon, sinceMarker };

// The driver runs it beside the window, which must go on drawing: node daemon.cjs <out> <codex>.
if (require.main === module) {
  const [, , out, codex] = process.argv;
  process.exit(removeDaemon({ out, codex, log: (line) => console.log(line) }) ? 0 : 1);
}
