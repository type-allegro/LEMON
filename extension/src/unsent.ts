// What the person did while no host took it (docs/extension.md section 4.3): a save, a commit or a
// command of a terminal, made while the host starts, restarts or does not answer. It waits here in
// its order for the next host that answers. The service asks for the next one and tells it.
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { JournalMethods } from "./shared/journal";

/** What can wait. The start of a terminal command never does: told late, it says nothing. */
export type RecordParams = Exclude<
  JournalMethods["journal.record"]["params"],
  { source: "terminalStart" }
>;

/** At most so many records and so much text wait; past that the oldest are left out. */
export const MAX_UNSENT = 200;
export const MAX_UNSENT_BYTES = 16 * 1024 * 1024;

interface Waiting {
  params: RecordParams;
  /** When it happened. */
  at: number;
  bytes: number;
}

export class Unsent {
  private waiting: Waiting[] = [];

  get size(): number {
    return this.waiting.length;
  }

  /** Takes a record in and returns how many older ones it left out for it. */
  add(params: RecordParams, at: number): number {
    // The older save of a file says nothing any more: its text is on no disk.
    if (params.source === "vscode") {
      const { root, path } = params.payload;
      this.waiting = this.waiting.filter(
        ({ params: old }) =>
          old.source !== "vscode" || old.payload.root !== root || old.payload.path !== path,
      );
    }
    const bytes = params.source === "vscode" ? Buffer.byteLength(params.payload.text) : 0;
    this.waiting.push({ params, at, bytes });
    let left = 0;
    let held = this.waiting.reduce((sum, one) => sum + one.bytes, 0);
    while (
      this.waiting.length > 1 &&
      (this.waiting.length > MAX_UNSENT || held > MAX_UNSENT_BYTES)
    ) {
      held -= this.waiting.shift()!.bytes;
      left++;
    }
    return left;
  }

  /** The oldest record that still holds, as it is told now: a save says when it was made. */
  async next(): Promise<{ params: RecordParams; done: () => void } | null> {
    for (;;) {
      const one = this.waiting[0];
      if (!one) return null;
      const done = () => {
        this.waiting = this.waiting.filter((other) => other !== one);
      };
      if (!(await holds(one))) {
        done();
        continue;
      }
      const { params, at } = one;
      return {
        params:
          params.source === "vscode" ? { ...params, payload: { ...params.payload, at } } : params,
        done,
      };
    }
  }
}

/**
 * Whether a save is still what its file holds. When an agent or a command wrote the file after it,
 * the save would come after their change in the journal and seem to undo it. The bytes say so, not
 * the time of the file, which may be of the same tick or of a clock that was set back. Only a file
 * in another encoding than UTF-8, which cannot be compared here, goes by its time.
 */
async function holds({ params, at }: Waiting): Promise<boolean> {
  if (params.source !== "vscode") return true;
  const { root, path, text } = params.payload;
  const file = join(root, ...path.split("/"));
  try {
    const disk = decoded(await readFile(file));
    return disk === null ? (await stat(file)).mtimeMs <= at : disk === text;
  } catch {
    return false;
  }
}

/** The text of a file without its byte order mark; null when it is no UTF-8. */
function decoded(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
