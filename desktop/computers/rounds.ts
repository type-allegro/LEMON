// What the main process asks of a host again and again while a paired computer is connected
// (docs/inside.md section 9.3): one round, a pause, and the next round. Rounds that a long call held
// back are not made up for.
import type { Clock } from "../update/updates.ts";

export interface RoundsOptions {
  clock: Clock;
  /** The pause between the end of a round and the next one. */
  ms: number;
  /** The pause after a round that failed, when it is another one. */
  failedMs?: number;
  round: () => Promise<void>;
  /** Hears why a round failed, once until one works again or fails for another reason. */
  log: (why: string) => void;
}

/** Why a question to a host failed, for the log: no sentence, because it can name a computer. */
export function whyFailed(error: unknown): string {
  const { kind, code } = (error ?? {}) as { kind?: unknown; code?: unknown };
  return typeof code === "string" ? code : typeof kind === "string" ? kind : "failed";
}

export class Rounds {
  private readonly options: RoundsOptions;
  private isDue = false;
  private hasBegun = false;
  private hasEnded = false;
  private told = "";
  private wake: () => void = () => undefined;

  constructor(options: RoundsOptions) {
    this.options = options;
  }

  begin(): void {
    if (this.hasBegun) return;
    this.hasBegun = true;
    void this.go();
  }

  /** The next round does not wait for the pause. */
  now(): void {
    this.isDue = true;
    this.wake();
  }

  end(): void {
    this.hasEnded = true;
    this.wake();
  }

  private async go(): Promise<void> {
    const { ms, failedMs = ms, round } = this.options;
    while (!this.hasEnded) {
      this.isDue = false;
      let pause = ms;
      try {
        await round();
        this.told = "";
      } catch (error) {
        pause = failedMs;
        this.tell(whyFailed(error));
      }
      if (!this.hasEnded && !this.isDue) await this.rest(pause);
    }
  }

  private tell(why: string): void {
    if (this.hasEnded || why === this.told) return;
    this.told = why;
    this.options.log(why);
  }

  private rest(ms: number): Promise<void> {
    return new Promise((done) => {
      const callOff = this.options.clock.later(ms, done);
      this.wake = () => {
        callOff();
        done();
      };
    });
  }
}
