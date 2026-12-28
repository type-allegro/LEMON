// How the window writes its own files (docs/desktop.md section 16.1).
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { patientlySync } from "../files.ts";

/** What such a file says. Throws when there is none, when it is broken and when it stays held. */
export const readJson = (file: string): unknown =>
  JSON.parse(patientlySync(() => readFileSync(file, "utf8")));

/** Writes `value` under a temporary name and renames it: a reader finds the old file or the new one. */
export function writeJson(file: string, value: unknown): void {
  const staged = `${file}.${process.pid}.tmp`;
  try {
    // One that a write before this could not remove has the name already.
    patientlySync(() => writeFileSync(staged, JSON.stringify(value) + "\n", { mode: 0o600 }));
    patientlySync(() => renameSync(staged, file));
  } catch (error) {
    try {
      rmSync(staged, { force: true });
    } catch {
      // The next write goes over it.
    }
    throw error;
  }
}
