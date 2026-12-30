// `<root>/app/computers.json` (docs/desktop.md section 2.2): when the host of each paired computer
// answered last, for a window that opens while the other computer is off.
import { isFields } from "../settings/settings.ts";
import { readJson, writeJson } from "../settings/write.ts";
import { isRef } from "./connection.ts";

export class Seen {
  private readonly file: string;
  private readonly log: (line: string) => void;
  private times: Map<string, number> | null = null;

  constructor(file: string, log: (line: string) => void) {
    this.file = file;
    this.log = log;
  }

  of(ref: string): number | null {
    this.times ??= this.read();
    return this.times.get(ref) ?? null;
  }

  /** Keeps these, and forgets every other one. */
  keep(times: ReadonlyMap<string, number | null>): void {
    const before = (this.times ??= this.read());
    const now = new Map([...times].filter((one): one is [string, number] => one[1] !== null));
    if (now.size === before.size && [...now].every(([ref, at]) => before.get(ref) === at)) return;
    this.times = now;
    try {
      writeJson(this.file, { v: 1, seen: Object.fromEntries(now) });
    } catch (error) {
      this.log(`computers.json could not be written: ${String(error)}`);
    }
  }

  /** A file that is not there, or says something else, is as good as none. */
  private read(): Map<string, number> {
    let said: unknown;
    try {
      said = readJson(this.file);
    } catch {
      return new Map();
    }
    const seen = isFields(said) && isFields(said.seen) ? said.seen : {};
    return new Map(
      Object.entries(seen).filter(
        (one): one is [string, number] => isRef(one[0]) && Number.isSafeInteger(one[1]),
      ),
    );
  }
}
