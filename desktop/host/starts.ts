// When the window starts its host, and when it gives up (docs/desktop.md section 16.2): at once the
// first time, then after 1, 2 and 5 s, and after five failures within a minute not until the person
// asks. Pure: the clock is an argument.

/** The wait after the first failure of a minute, the second, the third and the fourth. */
const DELAYS = [0, 1_000, 2_000, 5_000] as const;
const MINUTE = 60_000;
/** For how long a host that was started and still runs may be silent. */
const ANSWER_MS = 20_000;
/**
 * A host that ended right after its start found another one's lock: one that is starting beside it
 * answers within this time, and one that stops lets go of it.
 */
const SETTLE_MS = 1_000;

type Step =
  | { is: "asked" }
  | { is: "started"; at: number; ended: number | null }
  | { is: "waiting"; until: number }
  | { is: "answers" }
  | { is: "over" };

export class Starts {
  private step: Step = { is: "asked" };
  private failures: number[] = [];

  /** Nobody answers now. `runs`: the host that was started last still runs. */
  look(now: number, runs: boolean): "start" | "wait" | "stop" {
    const { step } = this;
    if (step.is === "over") return "stop";
    if (step.is === "started") {
      if (!runs) step.ended ??= now;
      const silent =
        step.ended === null ? now - step.at >= ANSWER_MS : now - step.ended >= SETTLE_MS;
      if (!silent) return "wait";
      this.fail(now, step.ended ?? now);
    } else if (step.is === "answers") this.fail(now, now);
    return this.next(now);
  }

  /** A host answers. When nobody does later, it went away. */
  answered(): void {
    this.step = { is: "answers" };
  }

  /** The person asked for it: what failed before does not count. */
  ask(): void {
    this.failures = [];
    if (this.step.is !== "started" && this.step.is !== "answers") this.step = { is: "asked" };
  }

  /** `since`: when it ended, from which the wait counts. */
  private fail(now: number, since: number): void {
    this.failures = [...this.failures.filter((at) => now - at < MINUTE), now];
    const wait = DELAYS[this.failures.length - 1];
    this.step = wait === undefined ? { is: "over" } : { is: "waiting", until: since + wait };
  }

  private next(now: number): "start" | "wait" | "stop" {
    if (this.step.is === "over") return "stop";
    if (this.step.is === "waiting" && now < this.step.until) return "wait";
    this.step = { is: "started", at: now, ended: null };
    return "start";
  }
}
