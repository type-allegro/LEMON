// Commands for the story of the reference, and what the host would answer of their output. They are of
// a step that has none in the story itself. Pure: the page of the part uses it too.
import type { AppEvent, Output } from "../../../shared/app.ts";
import type { Canned } from "../bridge.ts";

export const HERE = "w-expense-cli";
/** A step of the story in which no command ran. */
export const STEP = "d1";
const CALL = "claude-code/t1";
const MINUTE = 60_000;

export type State = "running" | "passed" | "failed" | "denied" | "ended";
const HOW: Record<State, Partial<AppEvent>> = {
  running: { until: null, ok: null },
  passed: { ok: true },
  failed: { ok: false },
  denied: { ok: false, denied: true },
  ended: { ok: null },
};

export interface Made {
  id: number;
  text: string;
  /** Unix milliseconds. */
  at: number;
  state?: State;
  kind?: "run" | "check";
  step?: string;
}

/** The event of a command, as the host tells it: it ran for half a minute. */
export const commandOf = ({ id, text, at, state = "passed", kind = "run", step = STEP }: Made) =>
  ({
    ...{ id, at, until: at + MINUTE / 2, call: CALL, subagent: null, actor: "claude-code", kind },
    ...{ files: [], created: [], deleted: [], lines: null, tests: null, step, prompt: null },
    ...{ text: { code: "event.line", args: { text }, text }, ok: true, ...HOW[state] },
  }) as AppEvent;

export const FIRST = 9001;
/** As many commands of a step as asked for, the oldest first, one a minute and the last at `at`. */
export const several = (count: number, at: number): AppEvent[] =>
  Array.from({ length: count }, (_, i) =>
    commandOf({ id: FIRST + i, text: `npm run part-${i + 1}`, at: at - (count - 1 - i) * MINUTE }),
  );

// ---- what they wrote ------------------------------------------------------------------------

export const output = (more: Partial<Output> = {}): Output => ({
  ...{ command: null, text: "53 tests passed\n", before: 0, exit: 0, took: 12_000 },
  ...more,
});
/** The answers of the host, by the event of the command. */
export const answersOf = (outputs: Record<number, Partial<Output>>): Record<string, Canned> =>
  Object.fromEntries(
    Object.entries(outputs).map(([event, more]) => [
      `app.output ${JSON.stringify({ project: HERE, event: Number(event) })}`,
      { result: output(more) },
    ]),
  );

/** A run of tests of which one failed, in so many lines. */
export const linesOf = (count: number): string =>
  Array.from({ length: count }, (_, i) =>
    i === count - 3
      ? "not ok 53 - test/csv.test.mjs:29  expected 2026-03-04, got 2026-03-03"
      : i === count - 1
        ? "# pass 52  # fail 1"
        : `ok ${i + 1} - reads line ${i + 1} of the file of the bank`,
  ).join("\n");
/** One line without a place to break it. */
export const LONG_LINE = "abcdefghij".repeat(400);

export const LONG_COMMAND =
  "node --test --test-concurrency=1 test/csv.test.mjs test/budget.test.mjs && npm run bench -- --month 2026-03";
