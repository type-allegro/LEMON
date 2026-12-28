// The lock of the one window is taken by one program after the other (docs/desktop.md section 16.3). On
// Linux and macOS Chromium makes it in two steps: a link that names the program, then a socket on which it
// listens. A program that came between the two found nobody listening, took the link for one that a dead
// program had left, and made its own: there were two windows.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** For how long a program waits for those before it. One that finds a window waits for its answer. */
const WAIT_MS = 5_000;
/**
 * The file that is held. Where something else has its place, every program finds that and holds the
 * second one; to move it away would take the file from under a program that has just made it anew.
 */
const FILES = ["starting", "starting-2"] as const;
const SQLITE_BUSY = 5;

/**
 * Holds `file` until `close` or the end of the program, however it ends: SQLite has the lock from the
 * system. Nothing is written, so the file stays empty. `busy` when somebody else holds it for longer than
 * `wait`, null when it cannot be held at all.
 */
function hold(file: string, wait: number): DatabaseSync | "busy" | null {
  let lock: DatabaseSync | null = null;
  try {
    lock = new DatabaseSync(file, { timeout: wait });
    lock.exec("BEGIN EXCLUSIVE");
    return lock;
  } catch (error) {
    lock?.close();
    return (error as { errcode?: number }).errcode === SQLITE_BUSY ? "busy" : null;
  }
}

/** Runs `take` while no other program of the data folder `root` does. Windows needs no turns. */
export function inTurn<T>(
  root: string,
  take: () => T,
  { wait = WAIT_MS, log = () => {} }: { wait?: number; log?: (line: string) => void } = {},
): T {
  let lock: DatabaseSync | "busy" | null = null;
  if (process.platform !== "win32") {
    for (const file of FILES) lock ??= hold(join(root, "app", file), wait);
    if (lock === null) log("No turn could be held: two starts at the same moment can both open.");
  }
  try {
    // The lock is taken before Chromium starts, when nothing else waits for this thread.
    return take();
  } finally {
    if (lock !== "busy") lock?.close();
  }
}
