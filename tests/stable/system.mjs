// What the plays of this folder ask the computer, and do to it, each in one function that Linux,
// Windows and macOS answer: which process is the host, who runs below whom, how a process is ended or
// stands still, what it takes, and what may be written. Linux says it in /proc. A Mac has none: `ps`
// lists its processes, and `lsof` says what one has open.
//
// A process has a name here that nothing else gets: its number on Linux, and on Windows the number with
// the time it began, because the number of one that ended is given out again within seconds. What ends or
// halts a process looks at both, through one handle.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { holdOpen } from "../win/hold.mjs";
import * as windows from "../win/processes.mjs";
import { scratch } from "../host.mjs";

const WINDOWS = process.platform === "win32";
const MAC = process.platform === "darwin";

/** What a program of the system prints. One that fails has printed what it knew. */
const said = (program, args) => spawnSync(program, args, { encoding: "utf8" }).stdout ?? "";

/** Whether these are the words of the host that serves `root`, as `ps` prints them. */
const serves = (command, root) => `${command} `.includes(` serve --root ${root} `);

/** The folder each of these processes of a Mac works in: `lsof` prints `p<number>` and `n<folder>`. */
function foldersOf(pids) {
  const found = new Map();
  if (pids.length === 0) return found;
  let pid;
  for (const line of said("lsof", ["-a", "-d", "cwd", "-p", pids.join(","), "-F", "pn"]).split(
    "\n",
  ))
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) found.set(pid, line.slice(1));
  return found;
}

/** Why a play has nothing to run on this system; false where it runs. */
export const only = {
  linux: (why) => ({ skip: process.platform !== "linux" && why }),
  unix: (why) => ({ skip: WINDOWS && why }),
  windows: (why) => ({ skip: !WINDOWS && why }),
};

/** From then on a question is answered at once: on Windows a program answers them that starts slowly. */
export const ready = async () => void (WINDOWS && (await windows.ready()));

// ---- who runs -----------------------------------------------------------------------------------

/** The process of the host that serves `root`, null while none runs. */
export async function hostOf(root) {
  // One that found the lock of another runs for a moment longer, and began later.
  if (WINDOWS) return (await windows.serving(root))[0] ?? null;
  if (MAC) {
    const hosts = windows.table().filter(({ command }) => serves(command, root));
    return hosts.sort((a, b) => a.made - b.made || a.pid - b.pid)[0]?.pid ?? null;
  }
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      if (args[1] === "serve" && args[args.indexOf("--root") + 1] === root) return Number(pid);
    } catch {
      // It ended meanwhile.
    }
  }
  return null;
}

/** The process that has this number now, null when it ended. Asked while its parent still holds it. */
export const processOf = async (pid) => (WINDOWS ? windows.nameOf(pid) : pid);

export async function isAlive(process_) {
  if (WINDOWS) return windows.isRunning(process_);
  try {
    return process.kill(process_, 0);
  } catch {
    return false;
  }
}

/**
 * The processes of a data folder with the real window: its hosts, and the main processes of the windows
 * that were started in `home`. Chromium writes over its own environment and arguments, so a window is
 * known by the folder a hook starts it in.
 */
export async function hostsAndWindows({ root, home, program }) {
  const folder = realpathSync(home);
  if (WINDOWS)
    return {
      hosts: await windows.serving(root),
      windows: await windows.windowsIn(program, folder),
    };
  if (MAC) {
    const all = windows.table();
    const mains = all.filter(
      ({ command }) => command.startsWith(program) && !command.includes(" --type="),
    );
    const folders = foldersOf(mains.map(({ pid }) => pid));
    return {
      hosts: all.filter(({ command }) => serves(command, root)).map(({ pid }) => pid),
      windows: mains.filter(({ pid }) => folders.get(pid) === folder).map(({ pid }) => pid),
    };
  }
  const found = { hosts: [], windows: [] };
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const line = readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ");
      if (line.includes(` serve --root ${root} `)) found.hosts.push(Number(pid));
      else if (line.startsWith(program) && !line.includes(" --type="))
        if (readlinkSync(`/proc/${pid}/cwd`) === folder) found.windows.push(Number(pid));
    } catch {
      // It ended meanwhile, or is of another user.
    }
  }
  return found;
}

/** `first` and all below them. */
function* below(first) {
  const children = new Map();
  const has = (parent, pid) => children.set(parent, [...(children.get(parent) ?? []), pid]);
  if (MAC) for (const { pid, parent } of windows.table()) has(parent, pid);
  for (const name of MAC ? [] : readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      has(Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]), Number(name));
    } catch {
      // It ended meanwhile.
    }
  }
  for (const left = [...first]; left.length;) {
    const pid = left.pop();
    yield pid;
    left.push(...(children.get(pid) ?? []));
  }
}

/**
 * Those that still run of the programs that some processes started: `parents` have the number, and when
 * each began and ended (null while it runs). Linux gives such a program another parent, so it names none.
 */
export async function leftBy(parents) {
  if (!WINDOWS) return [];
  const all = await windows.processes();
  return all
    .filter(({ parent, made }) =>
      parents.some(({ pid, from, to }) => pid === parent && made >= from && made <= (to ?? made)),
    )
    .map(({ process: left, name }) => ({ process: left, name }));
}

/**
 * Those that still run with a folder of a play in their words though the one that started them is gone,
 * without the hosts, which begin so: a program that a host began and did not come to let run stands still
 * for ever. Linux has no such beginning.
 */
export async function forgotten(folders) {
  if (!WINDOWS) return [];
  const all = await windows.processes();
  const plain = (text) => text.replaceAll("\\", "/").toLowerCase();
  const names = folders.map(plain);
  return all
    .filter(({ command }) => names.some((name) => plain(command).includes(name)))
    .filter(({ command }) => !command.includes(" serve --root "))
    .filter((one) => !all.some(({ pid, made }) => pid === one.parent && made <= one.made))
    .map(({ process: left, name, command }) => ({ process: left, name, command }));
}

/** Whether nobody runs a program or keeps others from it. Windows alone refuses to have it written. */
export function isFree(program) {
  try {
    closeSync(openSync(program, "r+"));
    return true;
  } catch (error) {
    if (["EBUSY", "EPERM", "EACCES", "ETXTBSY"].includes(error.code)) return false;
    throw error;
  }
}

// ---- what is done to them -----------------------------------------------------------------------

/** Sends `signal` to a process that may be gone. Whether it was there. */
function signals(pid, signal) {
  try {
    return process.kill(pid, signal);
  } catch {
    // It is.
    return false;
  }
}

/** Ends a process at once: it hears nothing of it, and its children live on. Whether it still ran. */
export const ends = async (process_) =>
  WINDOWS ? windows.end(process_) : signals(process_, "SIGKILL");

/**
 * Ends a process with all that it started and what those started, at one moment, as somebody does who
 * ends it with all below it in the Task Manager.
 */
export const endsWithAll = (process_) => windows.endBelow(process_, { itself: true });

/** The processes below one that runs. */
export async function belowOf(process_) {
  if (WINDOWS) return (await windows.below([process_])).filter((one) => one !== process_);
  return [...below([process_])].slice(1);
}

/** Lets a process stand still. */
export const halts = async (process_) =>
  WINDOWS ? windows.halt(process_, "suspend") : signals(process_, "SIGSTOP");

/** Lets it go on. */
export const goesOn = async (process_) =>
  WINDOWS ? windows.halt(process_, "resume") : signals(process_, "SIGCONT");

/**
 * Lets the processes with these numbers, which this one started, stand still with the host of `root` and
 * all below them. Answers which they are.
 */
export async function haltsAll(root, pids) {
  if (WINDOWS) return windows.haltAll(root, pids);
  const stopped = new Set();
  for (let more = true; more;) {
    more = false;
    // A process can have started another one before it was stopped itself.
    for (const pid of below([...pids, await hostOf(root)].filter(Boolean))) {
      if (stopped.has(pid)) continue;
      signals(pid, "SIGSTOP");
      stopped.add(pid);
      more = true;
    }
  }
  return [...stopped];
}

/**
 * How an agent starts a program that lives on when the agent is killed, as every one does on Linux. Node
 * ends those of its children on Windows with itself that are not detached; Codex does not.
 */
export const LIVES_ON = WINDOWS ? { detached: true, windowsHide: true } : { windowsHide: true };

/**
 * Whether a killed host is back only after a third of a second, and after more than one on a busy
 * computer. Killed again and again before it could answer, it would let no word of a play through.
 */
export const COMES_BACK_SLOWLY = WINDOWS;

/** The words before a program that opens windows: Linux has a screen of its own for them. */
export const onScreen = (program, args) =>
  process.platform === "linux" ? ["xvfb-run", ["-a", program, ...args]] : [program, args];

/** Whether the windows of a test come up before a person, who shall see few of them and none for long. */
export const ON_A_DESK = WINDOWS || MAC;

/**
 * Watches the screen for the windows of a program that was started in `home`. Resolves a function that
 * answers each one that was to be seen since then, also for a moment; null where nobody can tell.
 */
export const watchesScreen = async (program, home) =>
  WINDOWS ? windows.watchesScreen(program, realpathSync(home)) : async () => null;

// ---- what they take -----------------------------------------------------------------------------

/**
 * Private memory of a process in KiB, its open files (on Windows its handles) and its threads. A Mac
 * says all the memory that the process has in use, with what it shares.
 */
export async function takes(process_) {
  if (WINDOWS) return windows.takes(process_);
  if (MAC) {
    const pid = String(process_);
    // A line for each thread after the head, and a line `f<number>` for each open file.
    const threads = said("ps", ["-M", "-p", pid]).trim().split("\n").length - 1;
    const files = said("lsof", ["-p", pid, "-F", "f"]).split("\n");
    return {
      memory: Number(said("ps", ["-o", "rss=", "-p", pid]).trim()),
      files: files.filter((line) => /^f\d+$/.test(line)).length,
      threads,
    };
  }
  const status = readFileSync(`/proc/${process_}/status`, "utf8");
  const of = (name) => Number(status.match(new RegExp(`^${name}:\\s+(\\d+)`, "m"))[1]);
  return {
    memory: of("RssAnon"),
    files: readdirSync(`/proc/${process_}/fd`).length,
    threads: of("Threads"),
  };
}

/**
 * The home folder of the person whose data folder is `root`: a host of Windows takes only a data folder
 * below it. `make` makes one of its own.
 */
export const homeOf = (root, make) => (WINDOWS ? dirname(root) : make());

/** A folder for a data folder of many megabytes: too large for the temporary folder. */
export function roomyFolder(name) {
  // A host of Windows takes only a folder below the home folder, which is that of the tests here.
  if (WINDOWS) return scratch(name);
  const target = fileURLToPath(new URL("../../target", import.meta.url));
  mkdirSync(target, { recursive: true });
  return mkdtempSync(join(target, `${name}-`));
}

// ---- files --------------------------------------------------------------------------------------

/**
 * Keeps a file open as a backup does that reads it, until `stop`: on Windows it can be neither renamed
 * nor removed nor written then. Elsewhere that keeps nobody from anything.
 */
export async function keepsOpen(path) {
  if (WINDOWS) return holdOpen(path, "ReadWrite");
  const file = openSync(path, "r");
  let isOpen = true;
  return {
    async stop() {
      if (isOpen) closeSync(file);
      isOpen = false;
    },
  };
}

/** Everybody, by the number that Windows has for them in every language. */
const EVERYBODY = "*S-1-1-0";
/** To write, to append, to change what is said of a file, to remove it and what is in it. */
const WRITING = "(WD,AD,WEA,WA,DE,DC)";
/** To make files and folders in a folder, and to remove what is in it. */
const MAKING = "(WD,AD,DC)";

function icacls(...args) {
  const { status, stderr } = spawnSync("icacls.exe", args, { windowsHide: true, encoding: "utf8" });
  if (status !== 0) throw new Error(`icacls ended with ${status}: ${stderr}`);
}

/**
 * Whether new files may be made in some folders, and files removed: by their modes, or by a line in the
 * access list of the first, which holds all others. A host whose socket lies in its folder cannot begin
 * then, because the socket is a new file. One of Windows, and one of a folder with a long path, has it
 * elsewhere and can begin as long as it may write the files that are there, so they are closed too;
 * `andFiles: false` leaves them open. What is open stays as it was opened.
 */
export function mayWrite(folders, isAllowed, { andFiles = true } = {}) {
  if (!WINDOWS) {
    for (const folder of folders) {
      chmodSync(folder, isAllowed ? 0o700 : 0o500);
      if (!andFiles) continue;
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const file = join(folder, entry.name);
        const { mode } = statSync(file);
        chmodSync(file, isAllowed ? mode | 0o200 : mode & ~0o222);
      }
    }
    return;
  }
  const [root] = folders;
  const denied = andFiles ? `(OI)(CI)${WRITING}` : MAKING;
  if (isAllowed) icacls(root, "/remove:d", EVERYBODY);
  else icacls(root, "/deny", `${EVERYBODY}:${denied}`);
}

/** Bytes 120 to 127 of the shared memory file of SQLite are its locks. Nothing is ever written there. */
const LOCKS = [120, 8];

/**
 * Copies the data folder of a host that stands still as the disk holds it, without the socket and the
 * programs, which a host puts there again when it starts. Windows lets nobody read what another process
 * has locked: the lock of the host is an empty file, and the store's are left out of its shared memory.
 * That file is no part of the store and can be missing after the power was lost: without `withShared`
 * Windows plays that. Linux has it always.
 */
export function copiesData(root, to, { withShared = true } = {}) {
  withShared ||= !WINDOWS;
  const bin = join(root, "bin");
  const locked = new Set(WINDOWS ? ["owner.lock", "journal.sqlite-shm"] : []);
  const isLeft = (path) =>
    path !== bin &&
    !locked.has(relative(root, path)) &&
    (withShared || !path.endsWith("-shm")) &&
    !statSync(path).isSocket();
  cpSync(root, to, { recursive: true, filter: isLeft, preserveTimestamps: true });
  if (!WINDOWS) return;
  writeFileSync(join(to, "owner.lock"), "");
  if (!withShared) return;
  const file = openSync(join(root, "journal.sqlite-shm"), "r");
  try {
    const bytes = Buffer.alloc(statSync(join(root, "journal.sqlite-shm")).size);
    const [from, count] = LOCKS;
    readSync(file, bytes, 0, from, 0);
    readSync(file, bytes, from + count, bytes.length - from - count, from + count);
    writeFileSync(join(to, "journal.sqlite-shm"), bytes);
  } finally {
    closeSync(file);
  }
}
