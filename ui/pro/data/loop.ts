// The way every shared answer of Pro is kept new: one question at a time, asked when the host had
// news, and none while the host is away. What to ask is said by a step.
//
// The host is the one of this computer. For the one of a paired computer (far.ts) somebody else says
// when it can be asked, and wakes and stops the loop.
import { hostReady, useShell } from "../../state/shell.ts";

/** Whether the answer is still wanted: the host did not go away and the project is the same. */
export type Here = () => boolean;

/** Asks one thing. Resolves whether there may be more to ask. */
export type Step = (here: Here) => Promise<boolean>;

/** As many events as a screen needs at once, and as many as one answer may hold. */
export const FIRST = 1000;
export const PAGE = 5000;

export class Loop {
  readonly #step: Step;
  readonly #isReady: () => boolean;
  /** What was asked before a stop is not taken any more. */
  #turn = 0;
  #busy = false;
  #woken = false;

  constructor(step: Step, isReady: () => boolean = () => hostReady()) {
    this.#step = step;
    this.#isReady = isReady;
  }

  /** Something may be missing: looks for it now, or right after what is being asked. */
  readonly wake = (): void => {
    this.#woken = true;
    if (!this.#busy && this.#isReady()) void this.#run();
  };

  stop(): void {
    this.#turn += 1;
    this.#busy = false;
    this.#woken = false;
  }

  /** Looks at every news of this computer and when its host is back. Returns how to stop. */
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
