// The way of the window to the front on Windows (docs/desktop.md section 5.7, experiment E1). Windows
// refuses the foreground to a program in the background, and Electron does not hear of it: a window
// that was refused believes that it has the focus. The host knows a way, and it looks which window is
// in front.
import { outputOf } from "../background.ts";

const MOST_MS = 3_000;

/** `handle` as Electron gives it: the bytes of the number. */
export const numberOf = (handle: Buffer): string =>
  String(handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE());

/** Resolves whether the window is in front of all others. `host` is the host program. */
export const toFront = (host: string, handle: Buffer): Promise<boolean> =>
  outputOf(host, ["front", "--window", numberOf(handle)], { timeout: MOST_MS }).then(
    () => true,
    () => false,
  );
