// What the tests of this part put into the made-up project: decisions of every kind, a text as long as
// a person has to be able to read, and plans that were replaced or finished.
import type { Decision } from "../../../shared/journal.ts";
import type { Plan } from "../../../shared/plan.ts";
import { at } from "../drafts.ts";
import type { Sample } from "../sample.ts";

export const PROJECT = "w-expense-cli";
const DAY = 24 * 60;

export const decision = (id: number, change: Partial<Decision> = {}): Decision => ({
  ...{ id, number: id, workspace: PROJECT, key: `key ${id}`, value: `Text ${id}.` },
  ...{ status: "assumption", actor: "codex", session: 1, episode: null, event: null },
  ...{ rationale: null, paths: ["src/io/csv.mjs"], supersedes: null, replacedBy: null },
  ...{ created: at(700 + id), confirmed: null, seq: id },
  ...change,
});

/** 400 letters. */
export const LONG =
  "The import takes every line of the file in the order in which it stands there, keeps the words of the shop as they were written, reads an amount with a comma as well as one with a point, and leaves out a line only when it has no amount at all or when its day cannot be read. What it left out is counted and said at the end with the number of each line, so a person can find it there. `skip` tells it.";

/** 2 was replaced by 3, 4 was retired. */
export const MANY = [
  decision(1, {
    ...{ value: LONG, rationale: LONG },
    paths: ["src/io/csv.mjs", "src/a.mjs", "src/b.mjs", "test/csv.test.mjs", "src/deep/c.mjs"],
  }),
  decision(2, {
    ...{ status: "replaced", replacedBy: 3, value: "Days are read as day, month, year." },
  }),
  decision(3, {
    ...{ status: "decided", actor: "person", session: null, supersedes: 2 },
    value: "Days are read as year, month, day.",
  }),
  decision(4, { status: "retired", value: "Import writes a copy first." }),
];

export const told = (decisions: readonly Decision[]) => ({
  "journal.decisions": { result: { decisions } },
});

/** The plan of the sample as it was twice before: once finished, and replaced while it was at work. */
export function withOlder(sample: Sample): void {
  const plan = sample.plans[PROJECT]!;
  const copy = (id: string, title: string, state: Plan["state"], days: number, value: number) => ({
    ...structuredClone(plan),
    ...{ id, title, state, updated: at(600 - days * DAY) },
    percent: { value, done: value, total: 100, estimate: false, was: null },
  });
  const finished = copy("old-2", "First version", "done", 4, 100);
  for (const step of finished.steps) Object.assign(step, { state: "done", share: null, part: 1 });
  for (const feature of finished.features) feature.percent = 100;

  const replaced = copy("old-1", "Read bank exports by month and shop", "replaced", 20, 64);
  const [, added, dropped] = replaced.steps;
  const by = { at: at(0), conversation: "claude-code/1" };
  added!.reason = { kind: "added", text: "The bank writes amounts with a comma.", ...by };
  dropped!.state = "dropped";
  dropped!.reason = { kind: "dropped", text: "Nobody reads the old file any more.", ...by };
  sample.older = [replaced, finished];
}

/** The same with a step whose tasks say another part than its agent did, and a plan without a step. */
export function withTasks(sample: Sample): void {
  withOlder(sample);
  const [replaced] = sample.older!;
  const names = ["Read the amounts", "Read the days", "Name the shops", "Say what was left out"];
  Object.assign(replaced!.steps[0]!, {
    ...{ state: "doing", share: 0.9, part: 0.25 },
    tasks: names.map((name, i) => ({ name, done: i === 0 })),
  });
  const empty = structuredClone(replaced!);
  for (const step of empty.steps) Object.assign(step, { state: "dropped", part: 0 });
  for (const feature of empty.features) feature.percent = 0;
  Object.assign(empty, {
    ...{ id: "old-0", title: "Read every bank", updated: replaced!.updated - DAY * 60_000 },
    percent: { value: 0, done: 0, total: 0, estimate: false, was: null },
  });
  sample.older!.push(empty);
}
