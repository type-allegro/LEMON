// The news of a paired computer (docs/inside.md section 9.3): `journal.wait` over the one connection the
// two computers have. It never waits at the other host, because a call of the page would wait behind it.
import type { News } from "../host/link.ts";
import type { Ask } from "../host/work.ts";
import type { Clock } from "../update/updates.ts";
import { Rounds } from "./rounds.ts";

export const NEWS_MS = 500;

export interface FarNewsOptions {
  ask: Ask;
  clock: Clock;
  /** The first one comes at once, and it is the one after a gap when the computer was away. */
  onNews: (news: News) => void;
  log: (line: string) => void;
}

export class FarNews {
  private readonly options: FarNewsOptions;
  private readonly rounds: Rounds;
  /** Null until the host said it for the first time. */
  private seq: number | null = null;

  constructor(options: FarNewsOptions) {
    const { clock, log } = options;
    this.options = options;
    this.rounds = new Rounds({
      clock,
      ms: NEWS_MS,
      round: () => this.look(),
      log: (why) => log(`The news from there: ${why}.`),
    });
  }

  begin(): void {
    this.rounds.begin();
  }

  end(): void {
    this.rounds.end();
  }

  private async look(): Promise<void> {
    const { ask, onNews } = this.options;
    const after = this.seq ?? 0;
    const { seq, changed } = await ask("journal.wait", { after, timeoutMs: 0 });
    if (seq === this.seq) return;
    const first = this.seq === null;
    this.seq = seq;
    onNews({ seq, changed, first });
  }
}
