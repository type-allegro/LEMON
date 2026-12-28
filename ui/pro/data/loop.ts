// The way every shared answer of Pro is kept new: one question at a time, asked when the host had
// news, and none while the host is away. What to ask is said by a step.
import { hostReady, useShell } from "../../state/shell.ts";

/** Whether the answer is still wanted: the host did not go away and the project is the same. */
export type Here = () => boolean;

/** Asks one thing. Resolves whether there may be more to ask. */
export type Step = (here: Here) => Promise<boolean>;

export class Loop {
  readonly #step: Step;
  /** What was asked before a stop is not taken any more. */
  #turn = 0;
  #busy = false;
  #woken = false;

  constructor(step: Step) {
    this.#step = step;
  }

  /** Something may be missing: looks for it now, or right after what is being asked. */
  readonly wake = (): void => {
    this.#woken = true;
    if (!this.#busy && hostReady()) void this.#run();
  };

  stop(): void {
    this.#turn += 1;
    this.#busy = false;
    this.#woken = false;
  }

  /** Looks at every news and when the host is back. Returns how to stop. */
  start(): () => void {
    const end = useShell.subscribe((now, before) => {
      const other = hostReady(now) !== hostReady(before);
      if (other) this.stop();
      if (other || now.news !== before.news) this.wake();
    });
    this.wake();
    return () => {
      end();
      this.stop();
    };
  }

  async #run(): Promise<void> {
    this.#busy = true;
    const turn = this.#turn;
    const here = () => turn === this.#turn;
    while (here() && this.#woken) {
      this.#woken = false;
      while (here() && (await this.#step(here)));
    }
    if (here()) this.#busy = false;
  }
}

export const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
