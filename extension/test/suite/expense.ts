// What the scenes tell (docs/extension.md section 27.1, Scenes): one project, expense-cli, and the
// sessions that work in it. The window's fixture (extension/webview/session/fixture.ts, the
// contract's mockup) and the sessions the real host records say the same: the same project, the
// same files, the same task and the clock of the run. No VS Code here, so a script can play a story
// against a host alone. Synthetic data only: no agent runs and no model is called.
import type { SessionWindowState } from "../../src/shared/messages";
import {
  foldersReady,
  sessionFixture as contractSession,
  windowFixture as contractWindow,
} from "../../webview/session/fixture";

// --- the contract's fixture in the run's project and on the run's clock ------------------------

/** The clock of every fixture frame of a run: when its suite started. */
const clock = Date.now();
const YEAR = 366 * 24 * 3600e3;

/** Where the workspace fixture (tests/ext/real/workspace.mjs) has the files the contract names. */
const PLACES: Record<string, string> = {
  "src/ledger.ts": "src/core/ledger.ts",
  "src/money.ts": "src/core/money.ts",
};

/**
 * A copy of `value` with every moment moved by `by` ms and the paths of `PLACES`: the durations and the
 * order of the story stay, and its times are those of the run, as the hosts beside it have them.
 */
function placed<T>(value: T, by: number, now: number): T {
  if (typeof value === "number") return (Math.abs(value - now) < YEAR ? value + by : value) as T;
  if (typeof value === "string") return (PLACES[value] ?? value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => placed(item, by, now)) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, placed(item as unknown, by, now)]),
  ) as T;
}

/** A copy of a fixture whose every moment is `by` ms earlier. */
export const earlier = <T>(value: T, by: number): T => placed(value, -by, clock);

export { foldersReady };

/** The contract's window state, now: its host said that a Run can start in the folder. */
export function windowFixture(view: "live" | "first" | "empty" = "live"): SessionWindowState {
  const state = contractWindow(view);
  return foldersReady(placed(state, clock - state.now, state.now));
}

const contractNow = contractWindow().now;
/** The session the window's fixture selects, now. */
export const sessionFixture = placed(contractSession, clock - contractNow, contractNow);

// --- the files the sessions write --------------------------------------------------------------

const text = (...lines: string[]) => lines.join("\n") + "\n";

/** src/io/retry.ts after "The exchange rate test fails…": it asks again when the answer is late. */
export const RETRY_AFTER = text(
  'import { RateClient } from "./rates";',
  'import { sleep } from "./time";',
  "",
  "export async function rateWithRetry(client: RateClient, currency: string, limit = 3) {",
  "  for (let attempt = 1; attempt <= limit; attempt++) {",
  "    const result = await client.rate(currency, { timeoutMs: 2000 });",
  "    if (result.ok) return result;",
  '    if (result.reason !== "timeout") throw result.error;',
  "    await sleep(150 * attempt);",
  "  }",
  '  throw new Error("The rate timed out " + limit + " times");',
  "}",
);

/** src/budget/limits.ts, new. `utc`: as first written, with the month of the UTC day. */
export const limits = (utc = false) =>
  text(
    utc
      ? 'import { today } from "../core/date";'
      : 'import { monthKey, today } from "../core/date";',
    'import type { Expense } from "../core/expense";',
    'import { cents } from "../core/money";',
    'import { readText } from "../io/store";',
    'import { ofMonth } from "./month";',
    'import { spent } from "./spent";',
    "",
    "/** The most a category may cost in a month, in integer cents. */",
    "export type Limits = Record<string, number>;",
    "",
    'export async function loadLimits(file = "limits.json"): Promise<Limits> {',
    '  return JSON.parse((await readText(file)) || "{}") as Limits;',
    "}",
    "",
    "function month(date = today()): string {",
    utc ? "  return new Date(date).toISOString().slice(0, 7);" : "  return monthKey(date);",
    "}",
    "",
    "export function checkLimit(",
    "  category: string,",
    "  expenses: Expense[],",
    "  limits: Limits,",
    "  date?: string,",
    ") {",
    "  const sum = spent(ofMonth(expenses, month(date)), category);",
    "  const limit = limits[category] ?? null;",
    "  return { category, sum, limit, over: limit !== null && sum > limit };",
    "}",
    "",
    "export const overMessage = ({ category, sum, limit }: ReturnType<typeof checkLimit>) =>",
    "  `${category}: ${cents(sum)} of ${cents(limit ?? 0)} this month.`;",
  );

/** src/commands/add.ts with the check of the monthly limit after the expense is stored. */
export const ADD_AFTER = text(
  'import { checkLimit, loadLimits, overMessage } from "../budget/limits";',
  'import { parseCategory } from "../core/category";',
  'import type { Ledger } from "../core/ledger";',
  'import { cents, parseAmount } from "../core/money";',
  "",
  "/** What expenses add was given on the command line. */",
  "export interface AddOptions {",
  "  amount: string;",
  "  category: string;",
  "  note?: string;",
  "}",
  "",
  "/**",
  ' * expenses add 12.50 food "lunch"',
  " *",
  " * Stores one expense and prints what was added. The amount is kept in",
  " * integer cents, so the totals never drift.",
  " */",
  "export async function addExpense(",
  "  ledger: Ledger,",
  "  options: AddOptions,",
  "  print: (line: string) => void,",
  "): Promise<void> {",
  "  const amount = parseAmount(options.amount);",
  "  const category = parseCategory(options.category);",
  '  const note = options.note?.trim() ?? "";',
  "",
  "  const entry = await ledger.add({ amount, category, note });",
  "  print(`Added ${cents(entry.amount)}.`);",
  "  const status = checkLimit(category, await ledger.all(), await loadLimits());",
  "  if (status.over) print(overMessage(status));",
  "}",
);

/** test/budget.test.ts with the tests of the limits. */
export const BUDGET_TEST_AFTER = text(
  'import assert from "node:assert/strict";',
  'import test from "node:test";',
  'import { forecast } from "../src/budget/forecast";',
  'import { checkLimit } from "../src/budget/limits";',
  'import { spent } from "../src/budget/spent";',
  "",
  'const lunch = { amount: 1250, category: "food", note: "", date: "2026-12-18" };',
  "",
  'test("spent adds up one category", () => assert.equal(spent([lunch], "food"), 1250));',
  'test("forecast scales to the month", () => assert.equal(forecast(100, "2026-12-01"), 3100));',
  'test("a category over its limit says so", () => {',
  '  assert.equal(checkLimit("food", [lunch], { food: 1000 }, "2026-12-31").over, true);',
  "});",
);

// --- the stories the stand-in agents play --------------------------------------------------------

export type StandInStep = Record<string, unknown>;

export interface PlanItem {
  text: string;
  status: "pending" | "in_progress" | "completed" | "blocked";
}

/** `report_step`, as an agent calls it. */
export const report = (kind: string, words: string, items?: PlanItem[]): StandInStep => ({
  mcp: { tool: "report_step", arguments: { kind, text: words, ...(items ? { items } : {}) } },
});

/** A plan whose first `done` items are done and whose next one is being worked on. */
export const planItems = (items: readonly string[], done: number): PlanItem[] =>
  items.map((item, at) => ({
    text: item,
    status: at < done ? "completed" : at === done ? "in_progress" : "pending",
  }));

/** Claude Code's Read of a file of the workspace: the call and its result, as stream-json. */
export function read(path: string): StandInStep[] {
  const id = "toolu_read_" + path.replace(/\W+/g, "_");
  const line = (type: string, role: string, content: unknown) => ({
    emit: {
      type,
      message: { role, content: [content], ...(role === "assistant" ? { type: "message" } : {}) },
      parent_tool_use_id: null,
      session_id: "{{session}}",
    },
  });
  return [
    line("assistant", "assistant", {
      type: "tool_use",
      id,
      name: "Read",
      input: { file_path: "{{cwd}}/" + path },
    }),
    line("user", "user", { type: "tool_result", tool_use_id: id, content: "1\t" }),
  ];
}

/**
 * The host stores what the agent says and what it does on two ways: a pause between them keeps the
 * order of the story in the timeline.
 */
const pause: StandInStep = { sleep: 700 };

/** The task of the driven session: the title the window's fixture gives it too. */
export const LIMITS_TASK = "Add monthly budget limits";
/** The command its approval card asks for, in the fixture and in the host. Never allowed to run. */
export const LIMITS_COMMAND = "npm install date-fns@4";

const LIMITS_PLAN = [
  "Read how expenses are stored",
  "Add a limits module",
  "Check the limit when adding an expense",
  "Add the expense budget command",
  "Run all tests",
];
const LIMITS_PLAN_TEXT =
  "Read storage, add a limits module, check on add, add a budget command, run tests.";

/**
 * The driven session of the live screens, step for step what the fixture tells: a plan, a
 * hypothesis, a decision that is still an assumption, tests that fail for a reason and pass once it
 * is fixed, the edit of add.ts, and a request for `LIMITS_COMMAND` that waits for the person. `hold`
 * is how long that edit stays the last thing the agent did.
 */
export const limitsStory = (hold = 700): StandInStep[] => [
  { expect: "user" },
  report("plan", LIMITS_PLAN_TEXT, planItems(LIMITS_PLAN, 0)),
  report("hypothesis", "Amounts are stored as integer cents, so limits should be cents too."),
  ...["src/core/ledger.ts", "src/core/money.ts", "src/commands/add.ts", "bin/cli.ts"].flatMap(read),
  {
    mcp: {
      tool: "note_assumption",
      arguments: {
        key: "Monthly reset",
        value: "On the 1st of each month, local time",
        why: "The monthly report counts calendar months in local time.",
        paths: ["src/budget/limits.ts"],
      },
    },
  },
  pause,
  report("plan", LIMITS_PLAN_TEXT, planItems(LIMITS_PLAN, 1)),
  { write: { path: "src/budget/limits.ts", text: limits(true) } },
  { write: { path: "test/budget.test.ts", text: BUDGET_TEST_AFTER } },
  { run: "npm test" },
  pause,
  report("cause", "The month key used UTC, so 23:30 on the 31st counted as next month."),
  { write: { path: "src/budget/limits.ts", text: limits() } },
  { run: "npm test" },
  pause,
  report("plan", LIMITS_PLAN_TEXT, planItems(LIMITS_PLAN, 2)),
  { write: { path: "src/commands/add.ts", text: ADD_AFTER } },
  { sleep: hold },
  report("next", "Install date-fns, add the expense budget command, run all tests."),
  {
    approve: {
      tool: "Bash",
      input: {
        command: LIMITS_COMMAND,
        description: "Month boundaries in local time are simpler with date-fns.",
      },
    },
  },
  { run: LIMITS_COMMAND },
  { result: "Limits work without date-fns." },
  { expect: "user" },
];

const DECLINED_PLAN = [
  "Add a limits module with its test",
  "Find the month boundaries",
  "Check the limit when adding an expense",
];
const DECLINED_PLAN_TEXT =
  "Add a limits module, find where a month begins, check the limit when an expense is added.";

/**
 * The same task as a driven Claude Code session that asks twice for a package, is refused twice, and
 * goes on without it until the person stops it. The package manager runs only after an approval,
 * so it never does here.
 */
export function declinedStory(hold: number): StandInStep[] {
  const install = (description: string): StandInStep[] => [
    { approve: { tool: "Bash", input: { command: LIMITS_COMMAND, description } } },
    { run: LIMITS_COMMAND },
    // The refusal is stored before the agent says what it makes of it.
    pause,
  ];
  return [
    { expect: "user" },
    report("plan", DECLINED_PLAN_TEXT, planItems(DECLINED_PLAN, 0)),
    ...["src/core/ledger.ts", "src/commands/add.ts"].flatMap(read),
    { write: { path: "src/budget/limits.ts", text: limits(true) } },
    { write: { path: "test/budget.test.ts", text: BUDGET_TEST_AFTER } },
    pause,
    report("plan", DECLINED_PLAN_TEXT, planItems(DECLINED_PLAN, 1)),
    report("next", "Install date-fns for the month boundaries."),
    ...install("Month boundaries in local time are simpler with date-fns."),
    report("cause", "Without date-fns the month boundary has to be computed by hand."),
    // The next thing it does is no other way to the refused install: no row says so (section 9.4).
    { run: "grep -rn monthKey src" },
    pause,
    ...install("Only the month functions of date-fns are used."),
    report("progress", "Going on with the dates of the runtime, without a new package."),
    { write: { path: "src/budget/limits.ts", text: limits() } },
    pause,
    report("plan", DECLINED_PLAN_TEXT, planItems(DECLINED_PLAN, 2)),
    { sleep: hold },
    { result: "Stopped before add.ts was changed." },
  ];
}

/** The part of one agent in a Run: the file it writes and what it says of its work. */
export interface RunPart {
  path: string;
  text: string;
  /** Its plan in a sentence, and the two items of it: the file, then the check. */
  plan: string;
  items: readonly [string, string];
  done: string;
}

/**
 * One stand-in agent of a Run: it plans, writes its file, checks it and says it is done, every item
 * of its plan with it. With `hold` it stays at its check that many milliseconds. Codex counts its
 * tokens as it goes, as the app-server does; the stand-in of Claude Code does so by itself.
 */
export function runStory(
  tool: "claude" | "codex",
  { path, text: content, plan, items, done }: RunPart,
  hold?: number,
): StandInStep[] {
  const tokens = (inputTokens: number, outputTokens: number): StandInStep[] =>
    tool === "codex"
      ? [
          {
            usage: {
              total: {
                inputTokens,
                cachedInputTokens: Math.round(inputTokens * 0.8),
                outputTokens,
                reasoningOutputTokens: Math.round(outputTokens * 0.3),
              },
            },
          },
        ]
      : [];
  return [
    { expect: "user" },
    report("plan", plan, planItems(items, 0)),
    { write: { path, text: content } },
    ...tokens(38_400, 910),
    report("plan", plan, planItems(items, 1)),
    ...(hold ? [{ sleep: hold }] : []),
    ...tokens(61_700, 1_480),
    report("plan", plan, planItems(items, 2)),
    { result: done },
  ];
}
