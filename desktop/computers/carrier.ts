// Carries the calls of plan tools that wait at one host to the host of their plan, and the answers back
// (docs/inside.md section 9.3, `The way of a report`). An agent waits for each: every one is answered
// within `CARRY_MS`, or its host answers the agent itself in its own time (docs/desktop.md section 7.11).
import type { PlanCarry } from "../../shared/app.ts";
import type { Coded } from "../../shared/journal.ts";
import type { Params } from "../../shared/host.ts";
import { inEnglish } from "../host/refusal.ts";
import type { Clock } from "../update/updates.ts";
import { Rounds } from "./rounds.ts";

/** For how long the host of the plan may take. The host that waits gives a call out again after 20 s. */
export const CARRY_MS = 15_000;

export type Answer = Params<"plan.carried">["answer"];

/** A refusal as the agent gets it: in English, with the code of its sentence. */
export function refusedOf(error: unknown): Coded {
  const { code, args, message } = error as Partial<Coded> & { code?: unknown; message?: unknown };
  return {
    // Most refusals of the plan tools are for the agent alone and have no code.
    code: typeof code === "string" ? code : "host.error.refused",
    args: args ?? {},
    text: inEnglish(typeof message === "string" ? message : String(error)),
  };
}

export interface CarrierOptions {
  clock: Clock;
  /** The pauses between two questions for calls, and after one that failed. */
  ms: number;
  failedMs?: number;
  /** Asks the host that keeps the calls. */
  carry: () => Promise<{ calls: PlanCarry[] }>;
  /** Does one at the host of its plan. */
  far: (call: PlanCarry) => Promise<unknown>;
  /** Why a call that was given to the host of its plan has no answer. */
  unsure: (call: PlanCarry) => Error;
  /** Brings the answer back. */
  carried: (id: string, answer: Answer) => Promise<unknown>;
  log: (line: string) => void;
}

interface Hand {
  /** Ends the wait for the host of the plan. */
  giveUp: () => void;
  done: Promise<void>;
}

export class Carrier {
  private readonly options: CarrierOptions;
  private readonly rounds: Rounds;
  /** The calls that are on their way, by their ID. */
  private readonly hands = new Map<string, Hand>();

  constructor(options: CarrierOptions) {
    const { clock, ms, failedMs = ms, log } = options;
    this.options = options;
    this.rounds = new Rounds({
      clock,
      ms,
      failedMs,
      round: async () => {
        const { calls } = await options.carry();
        for (const call of calls) this.take(call);
      },
      log: (why) => log(`The calls of plan tools: ${why}.`),
    });
  }

  begin(): void {
    this.rounds.begin();
  }

  /** Takes no more calls and answers those on their way. Resolves when their host has the answers. */
  async end(): Promise<void> {
    this.rounds.end();
    const hands = [...this.hands.values()];
    for (const { giveUp } of hands) giveUp();
    await Promise.all(hands.map(({ done }) => done));
  }

  /** Beside the others: a slow one holds none of them. */
  private take(call: PlanCarry): void {
    // One that is on its way can be given out once more.
    if (this.hands.has(call.id)) return;
    const { clock, far, unsure } = this.options;
    // Made now: the computer can be removed until it is said.
    const why = unsure(call);
    let giveUp: () => void = () => undefined;
    const late = new Promise<never>((_, reject) => (giveUp = () => reject(why)));
    const callOff = clock.later(CARRY_MS, giveUp);
    const done = Promise.race([far(call), late])
      .then(
        (result): Answer => ({ result: result ?? null }),
        (error: unknown): Answer => ({ refused: refusedOf(error) }),
      )
      .then((answer) => {
        callOff();
        return this.bring(call.id, answer);
      })
      .finally(() => this.hands.delete(call.id));
    this.hands.set(call.id, { giveUp, done });
  }

  /** What does not arrive is given out again by the host that waits, and done once. */
  private async bring(id: string, answer: Answer): Promise<void> {
    try {
      await this.options.carried(id, answer);
    } catch (error) {
      this.options.log(`An answer to a plan tool did not arrive: ${(error as Error).name}.`);
    }
  }
}
