// A file that another program has open (docs/desktop.md section 16.1). A virus scanner, an indexer or
// a backup looks at a new file for some milliseconds, and Windows lets nobody read, write, rename or
// remove it meanwhile. Whoever needs the file waits a little and tries again.
import { setTimeout as delay } from "node:timers/promises";
import type { Platform } from "./host/paths.ts";

const BUSY = new Set(["EBUSY", "EPERM", "EACCES"]);

/** Whether `error` is what Windows answers for such a file. Elsewhere it is never one. */
export const isHeld = (error: unknown, platform: Platform = process.platform): boolean =>
  platform === "win32" && BUSY.has((error as NodeJS.ErrnoException | null)?.code ?? "");

export interface Patience {
  platform?: Platform;
  /** How long the waits are together. */
  ms?: number;
}

/** For how long somebody waits who clicked, or who looks at a window that opens. */
const CLICK_MS = 500;

/** The waits before each new try, longer from one to the next, `ms` together. */
function* waits(ms: number): Generator<number, void, void> {
  for (let left = ms, step = 5; left > 0; left -= step, step = Math.min(step * 2, 200))
    yield Math.min(step, left);
}

/** Does `work`, again and again while its file is held. What it answers in the end is the answer. */
export async function patiently<T>(
  work: () => Promise<T>,
  options: Patience & { wait?: (ms: number) => Promise<unknown> } = {},
): Promise<T> {
  const { platform, ms = CLICK_MS, wait = delay } = options;
  for (const step of waits(ms)) {
    try {
      return await work();
    } catch (error) {
      if (!isHeld(error, platform)) throw error;
    }
    await wait(step);
  }
  return work();
}

/** Stops this thread. */
const pause = (ms: number): void =>
  void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** `patiently` for what has to be done before anything else goes on, as when the window closes. */
export function patientlySync<T>(
  work: () => T,
  options: Patience & { wait?: (ms: number) => void } = {},
): T {
  const { platform, ms = CLICK_MS, wait = pause } = options;
  for (const step of waits(ms)) {
    try {
      return work();
    } catch (error) {
      if (!isHeld(error, platform)) throw error;
    }
    wait(step);
  }
  return work();
}
