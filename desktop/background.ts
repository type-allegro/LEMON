// The programs the app starts and does not show: the host, git, an agent that is asked something. The
// window's program has no console, and Windows gives a console program that such a one starts a
// console of its own, whose window takes the focus from the person.
import {
  execFile,
  spawn,
  type ChildProcess,
  type ExecFileOptions,
  type SpawnOptions,
} from "node:child_process";
import { closeSync, openSync, readSync } from "node:fs";
import { promisify } from "node:util";

const hidden = { windowsHide: true } as const;

export const startHidden = (
  program: string,
  args: readonly string[],
  options: SpawnOptions,
): ChildProcess => spawn(program, args, { ...options, ...hidden });

/** What a program prints. Rejects when it cannot start or does not end well. */
export async function outputOf(
  program: string,
  args: readonly string[],
  options: ExecFileOptions,
): Promise<string> {
  const { stdout } = await promisify(execFile)(program, args, { ...options, ...hidden });
  return stdout.toString();
}

/**
 * Whether a program of Windows (`.exe`) has a console and no windows, by the word its header has for
 * that. False for a file that is none or cannot be read.
 */
export function hasConsole(program: string): boolean {
  const CONSOLE = 3;
  let file: number;
  try {
    file = openSync(program, "r");
  } catch {
    return false;
  }
  try {
    const read = (at: number, length: number) => {
      const bytes = Buffer.alloc(length);
      return readSync(file, bytes, 0, length, at) === length ? bytes : null;
    };
    if (read(0, 2)?.toString("latin1") !== "MZ") return false;
    const header = read(0x3c, 4)?.readUInt32LE();
    if (header === undefined || read(header, 4)?.toString("latin1") !== "PE\0\0") return false;
    // Behind the signature (4), the file header (20) and 68 bytes of the optional header.
    return read(header + 92, 2)?.readUInt16LE() === CONSOLE;
  } catch {
    return false;
  } finally {
    closeSync(file);
  }
}
