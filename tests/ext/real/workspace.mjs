// The synthetic git workspace of the real suite and of the scene suites: expense-cli, the project
// the contract's fixture and the mockups show (extension/webview/session/fixture.ts), so that the
// title bar, the Project Map, the sessions and the files of one frame name one project
// (docs/extension.md section 27.1). real.ts edits src/io/retry.ts and expects exactly the lines of
// RETRY_BEFORE before the edit.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const RETRY_BEFORE = [
  'import { RateClient } from "./rates";',
  "",
  "export async function rateWithRetry(client: RateClient, currency: string) {",
  "  const result = await client.rate(currency, { timeoutMs: 2000 });",
  "  if (!result.ok) throw result.error;",
  "  return result;",
  "}",
  "",
].join("\n");

/**
 * The files of the project, before any session: the entry bin/cli.ts, the modules commands, budget,
 * report, core and io under src/, and the tests. They import each other as the fixture's graph says
 * (src/budget/limits.ts, its 31st file, is what the sessions of the scenes add), and they compile
 * without an error before and after the edits of the suites, so VS Code's problems count in the
 * status bar of every frame is zero, as in a project a person works in.
 */
const FILES = {
  ".gitignore": "node_modules/\n",
  "README.md": "# expense-cli\n\nTrack your expenses from the terminal.\n",
  "package.json":
    JSON.stringify(
      {
        name: "expense-cli",
        version: "0.4.0",
        private: true,
        type: "module",
        bin: { expenses: "bin/cli.ts" },
        // The stand-in agents run it: tsx is the stub of installPackages.
        scripts: { test: "tsx --test" },
        devDependencies: { "@types/node": "^24.0.0", tsx: "^4.20.0", typescript: "^5.9.0" },
      },
      null,
      2,
    ) + "\n",
  "tsconfig.json":
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          // A program of the terminal: the types of a browser would keep TypeScript, and each hover of
          // a test, waiting some seconds more for the project.
          lib: ["ES2023"],
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          noEmit: true,
          types: ["node"],
        },
        include: ["bin", "src", "test"],
      },
      null,
      2,
    ) + "\n",
  "bin/cli.ts": [
    'import { addExpense } from "../src/commands/add";',
    'import { convert } from "../src/commands/convert";',
    'import { help } from "../src/commands/help";',
    'import { importCsv } from "../src/commands/import";',
    'import { listExpenses, openLedger } from "../src/commands/list";',
    'import { showReport } from "../src/commands/report";',
    "",
    "const [command, ...args] = process.argv.slice(2);",
    "const print = (line: string) => console.log(line);",
    "const ledger = openLedger();",
    "",
    'if (command === "add") {',
    '  await addExpense(ledger, { amount: args[0] ?? "", category: args[1] ?? "", note: args[2] }, print);',
    '} else if (command === "list") await listExpenses(ledger, print);',
    'else if (command === "report") await showReport(ledger, print);',
    'else if (command === "import") await importCsv(ledger, args[0] ?? "", print);',
    'else if (command === "convert") await convert(ledger, args[0] ?? "", print);',
    "else help(print);",
    "",
  ].join("\n"),
  "src/commands/add.ts": [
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
    "}",
    "",
  ].join("\n"),
  "src/commands/convert.ts": [
    'import type { Ledger } from "../core/ledger";',
    'import { cents, total } from "../core/money";',
    'import { rates } from "../io/rates";',
    'import { rateWithRetry } from "../io/retry";',
    "",
    "export async function convert(ledger: Ledger, currency: string, print: (line: string) => void) {",
    "  const { rate } = await rateWithRetry(rates, currency);",
    "  const sum = total((await ledger.all()).map((expense) => expense.amount));",
    "  print(`${cents(Math.round(sum * rate))} ${currency}`);",
    "}",
    "",
  ].join("\n"),
  "src/commands/help.ts": [
    "export function help(print: (line: string) => void) {",
    '  print("expenses add <amount> <category> [note]");',
    '  print("expenses list | report | import <file> | convert <currency>");',
    "}",
    "",
  ].join("\n"),
  "src/commands/import.ts": [
    'import { parseCategory } from "../core/category";',
    'import type { Ledger } from "../core/ledger";',
    'import { parseAmount } from "../core/money";',
    'import { readText } from "../io/store";',
    "",
    "export async function importCsv(ledger: Ledger, file: string, print: (line: string) => void) {",
    '  const rows = (await readText(file)).trim().split("\\n");',
    "  for (const row of rows) {",
    '    const [amount = "", category = "", note = ""] = row.split(",");',
    "    await ledger.add({ amount: parseAmount(amount), category: parseCategory(category), note });",
    "  }",
    "  print(`Imported ${rows.length} expenses.`);",
    "}",
    "",
  ].join("\n"),
  "src/commands/list.ts": [
    'import { Ledger } from "../core/ledger";',
    'import { cents } from "../core/money";',
    "",
    'export const openLedger = () => new Ledger("expenses.json");',
    "",
    "export async function listExpenses(ledger: Ledger, print: (line: string) => void) {",
    "  for (const expense of await ledger.all()) {",
    "    print(`${expense.date}  ${cents(expense.amount)}  ${expense.category}  ${expense.note}`);",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/commands/report.ts": [
    'import { overview } from "../budget/overview";',
    'import type { Ledger } from "../core/ledger";',
    'import { monthly } from "../report/monthly";',
    "",
    "export async function showReport(ledger: Ledger, print: (line: string) => void) {",
    "  const expenses = await ledger.all();",
    "  for (const line of monthly(expenses)) print(line);",
    "  print(overview(expenses));",
    "}",
    "",
  ].join("\n"),
  "src/budget/forecast.ts": [
    'import { daysInMonth } from "../core/date";',
    "",
    "/** What the month will cost if the rest of it goes on as it began. */",
    "export function forecast(spent: number, date: string): number {",
    "  return Math.round((spent / Number(date.slice(8, 10))) * daysInMonth(date));",
    "}",
    "",
  ].join("\n"),
  "src/budget/month.ts": [
    'import { monthKey } from "../core/date";',
    'import type { Expense } from "../core/expense";',
    "",
    "/** The expenses of one month, by its key (2026-12). */",
    "export function ofMonth(expenses: Expense[], key: string): Expense[] {",
    "  return expenses.filter((expense) => monthKey(expense.date) === key);",
    "}",
    "",
  ].join("\n"),
  "src/budget/overview.ts": [
    'import { monthKey, today } from "../core/date";',
    'import type { Expense } from "../core/expense";',
    'import { cents } from "../core/money";',
    'import { forecast } from "./forecast";',
    'import { ofMonth } from "./month";',
    'import { spent } from "./spent";',
    "",
    "export function overview(expenses: Expense[], date = today()): string {",
    "  const sum = spent(ofMonth(expenses, monthKey(date)));",
    "  return `Spent ${cents(sum)}, on the way to ${cents(forecast(sum, date))}.`;",
    "}",
    "",
  ].join("\n"),
  "src/budget/spent.ts": [
    'import type { Expense } from "../core/expense";',
    'import { total } from "../core/money";',
    "",
    "/** What the expenses add up to, in cents; with a category, only its own. */",
    "export function spent(expenses: Expense[], category?: string): number {",
    "  return total(",
    "    expenses",
    "      .filter((expense) => !category || expense.category === category)",
    "      .map((expense) => expense.amount),",
    "  );",
    "}",
    "",
  ].join("\n"),
  "src/report/monthly.ts": [
    'import { monthKey } from "../core/date";',
    'import type { Expense } from "../core/expense";',
    'import { groupBy } from "./group";',
    'import { heading } from "./heading";',
    'import { table } from "./table";',
    "",
    "/** The lines of expenses report: a table of the categories for each month. */",
    "export function monthly(expenses: Expense[]): string[] {",
    "  const months = groupBy(expenses, (expense) => monthKey(expense.date));",
    "  return [...months].flatMap(([key, list]) => [heading(key), ...table(list)]);",
    "}",
    "",
  ].join("\n"),
  "src/report/group.ts": [
    "export function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {",
    "  const groups = new Map<string, T[]>();",
    "  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);",
    "  return groups;",
    "}",
    "",
  ].join("\n"),
  "src/report/heading.ts": [
    "export function heading(month: string): string {",
    "  return `== ${month} ==`;",
    "}",
    "",
  ].join("\n"),
  "src/report/table.ts": [
    'import type { Expense } from "../core/expense";',
    'import { cents, total } from "../core/money";',
    'import { groupBy } from "./group";',
    "",
    "export function table(expenses: Expense[]): string[] {",
    "  const categories = groupBy(expenses, (expense) => expense.category);",
    "  return [...categories].map(",
    "    ([name, list]) => `${name.padEnd(12)}${cents(total(list.map((e) => e.amount)))}`,",
    "  );",
    "}",
    "",
  ].join("\n"),
  "src/core/category.ts": [
    'const CATEGORIES = ["food", "travel", "home", "fun", "other"];',
    "",
    "export function parseCategory(text: string): string {",
    "  const name = text.trim().toLowerCase();",
    '  return CATEGORIES.includes(name) ? name : "other";',
    "}",
    "",
  ].join("\n"),
  "src/core/date.ts": [
    "/** A day as 2026-12-18, in local time. */",
    "export function today(now = new Date()): string {",
    "  const two = (n: number) => String(n).padStart(2, '0');",
    "  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;",
    "}",
    "",
    "/** The month of a day: 2026-12. */",
    "export const monthKey = (date: string) => date.slice(0, 7);",
    "",
    "export const daysInMonth = (date: string) =>",
    "  new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0).getDate();",
    "",
  ].join("\n"),
  "src/core/expense.ts": [
    "export interface Expense {",
    "  /** Integer cents. */",
    "  amount: number;",
    "  category: string;",
    "  note: string;",
    "  /** 2026-12-18 */",
    "  date: string;",
    "}",
    "",
  ].join("\n"),
  "src/core/ledger.ts": [
    'import { readText, writeText } from "../io/store";',
    'import { today } from "./date";',
    'import type { Expense } from "./expense";',
    "",
    "/** The expenses of one file, oldest first. */",
    "export class Ledger {",
    "  constructor(private readonly file: string) {}",
    "",
    "  async all(): Promise<Expense[]> {",
    '    return JSON.parse((await readText(this.file)) || "[]") as Expense[];',
    "  }",
    "",
    '  async add(expense: Omit<Expense, "date">): Promise<Expense> {',
    "    const entry = { ...expense, date: today() };",
    "    await writeText(this.file, JSON.stringify([...(await this.all()), entry]));",
    "    return entry;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/core/money.ts": [
    "export const total = (amounts: number[]) => amounts.reduce((sum, amount) => sum + amount, 0);",
    "",
    "/** 1250 as 12.50 */",
    "export const cents = (amount: number) => (amount / 100).toFixed(2);",
    "",
    "export function parseAmount(text: string): number {",
    "  const amount = Math.round(Number(text) * 100);",
    "  if (!Number.isFinite(amount) || amount <= 0) throw new Error(`Not an amount: ${text}`);",
    "  return amount;",
    "}",
    "",
  ].join("\n"),
  "src/io/rates.ts": [
    "export interface RateResult {",
    "  ok: boolean;",
    "  status: number;",
    "  rate: number;",
    '  reason?: "timeout" | "unknown currency";',
    "  error?: Error;",
    "}",
    "",
    "/** Asks the exchange rate service for one currency. */",
    "export interface RateClient {",
    "  rate(currency: string, options: { timeoutMs: number }): Promise<RateResult>;",
    "}",
    "",
    "export const rates: RateClient = {",
    "  async rate(currency) {",
    "    const known: Record<string, number> = { EUR: 1, USD: 1.08, KRW: 1610 };",
    "    const rate = known[currency.toUpperCase()] ?? 0;",
    '    if (!rate) return { ok: false, status: 404, rate, reason: "unknown currency" };',
    "    return { ok: true, status: 200, rate };",
    "  },",
    "};",
    "",
  ].join("\n"),
  "src/io/retry.ts": RETRY_BEFORE,
  "src/io/store.ts": [
    'import { readFile, writeFile } from "node:fs/promises";',
    "",
    'export const readText = (file: string) => readFile(file, "utf8").catch(() => "");',
    "export const writeText = (file: string, text: string) => writeFile(file, text);",
    "",
  ].join("\n"),
  "src/io/time.ts": [
    "export function sleep(ms: number): Promise<void> {",
    "  return new Promise((resolve) => setTimeout(resolve, ms));",
    "}",
    "",
  ].join("\n"),
  "test/add.test.ts": [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    'import { addExpense } from "../src/commands/add";',
    'import { Ledger } from "../src/core/ledger";',
    "",
    'test("add prints the amount", async () => {',
    "  const lines: string[] = [];",
    '  const ledger = new Ledger("/dev/null");',
    '  await addExpense(ledger, { amount: "12.5", category: "food" }, (line) => lines.push(line));',
    "  assert.match(lines.join(), /12\\.50/);",
    "});",
    "",
  ].join("\n"),
  "test/budget.test.ts": [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    'import { forecast } from "../src/budget/forecast";',
    'import { spent } from "../src/budget/spent";',
    "",
    'const lunch = { amount: 1250, category: "food", note: "", date: "2026-12-18" };',
    "",
    'test("spent adds up one category", () => assert.equal(spent([lunch], "food"), 1250));',
    'test("forecast scales to the month", () => assert.equal(forecast(100, "2026-12-01"), 3100));',
    "",
  ].join("\n"),
  "test/ledger.test.ts": [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    'import { Ledger } from "../src/core/ledger";',
    "",
    'test("a new ledger is empty", async () => {',
    '  assert.deepEqual(await new Ledger("/no/such/file.json").all(), []);',
    "});",
    "",
  ].join("\n"),
  "test/money.test.ts": [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    'import { cents, parseAmount } from "../src/core/money";',
    "",
    'test("amounts are integer cents", () => assert.equal(parseAmount("12.50"), 1250));',
    'test("cents prints two digits", () => assert.equal(cents(1250), "12.50"));',
    "",
  ].join("\n"),
  "test/monthly.test.ts": [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    'import { monthly } from "../src/report/monthly";',
    "",
    'test("no expenses, no lines", () => assert.deepEqual(monthly([]), []));',
    "",
  ].join("\n"),
  "test/rates.test.ts": [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    'import { rates } from "../src/io/rates";',
    'import { rateWithRetry } from "../src/io/retry";',
    "",
    'test("a known currency has a rate", async () => {',
    '  assert.equal((await rateWithRetry(rates, "EUR")).rate, 1);',
    "});",
    "",
  ].join("\n"),
};

/**
 * What the project uses of Node, as its installed @types/node would say it: without it VS Code
 * counts an error for every open file that imports a module of Node.
 */
const NODE_TYPES = [
  "declare const process: { argv: string[]; exitCode?: number };",
  "declare const console: { log(...data: unknown[]): void; error(...data: unknown[]): void };",
  "declare function setTimeout(run: (...args: any[]) => void, ms?: number): unknown;",
  'declare module "node:fs/promises" {',
  '  export function readFile(file: string, encoding: "utf8"): Promise<string>;',
  "  export function writeFile(file: string, text: string): Promise<void>;",
  "}",
  'declare module "node:test" {',
  "  export default function test(name: string, body: () => void | Promise<void>): void;",
  "}",
  'declare module "node:assert/strict" {',
  "  const assert: {",
  "    equal(actual: unknown, expected: unknown): void;",
  "    deepEqual(actual: unknown, expected: unknown): void;",
  "    match(text: string, pattern: RegExp): void;",
  "  };",
  "  export default assert;",
  "}",
  "",
].join("\n");

/**
 * What `npm test` runs instead of tsx, in the words of node --test: the 43 tests pass, and two of
 * them fail while src/budget/limits.ts takes the month of the UTC day, the mistake the agent of the
 * live screens makes and corrects (extension/test/suite/expense.ts).
 */
const TEST_RUNNER = `#!/usr/bin/env node
const { readFileSync } = require("node:fs");
let limits = "";
try {
  limits = readFileSync("src/budget/limits.ts", "utf8");
} catch {}
const failed = limits.includes("toISOString") ? 2 : 0;
if (failed) console.log("✖ a category over its limit says so\\n✖ a limit starts again on the 1st");
console.log("ℹ tests 43\\nℹ pass " + (43 - failed) + "\\nℹ fail " + failed);
process.exitCode = failed ? 1 : 0;
`;

/**
 * The packages of the project, as `npm install` would leave them, in node_modules: git ignores
 * them, and extension/test/suite/hostRoot.ts `resetWorkspace` leaves them in place.
 */
function installPackages(put) {
  put(
    "node_modules/@types/node/package.json",
    JSON.stringify({ name: "@types/node", version: "24.0.0", types: "index.d.ts" }) + "\n",
  );
  put("node_modules/@types/node/index.d.ts", NODE_TYPES);
  put("node_modules/.bin/tsx", TEST_RUNNER, 0o755);
  put("node_modules/.bin/tsx.cmd", '@node "%~dp0tsx" %*\r\n');
}

/** `<dir>/expense-cli` on branch main with the files above committed. */
export function makeWorkspace(dir, env) {
  const workspace = join(dir, "expense-cli");
  const put = (path, text, mode = 0o644) => {
    mkdirSync(dirname(join(workspace, path)), { recursive: true });
    writeFileSync(join(workspace, path), text, { mode });
  };
  for (const [path, text] of Object.entries(FILES)) put(path, text);
  installPackages(put);
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Mina", "-c", "user.email=mina@example.invalid", ...args],
      { cwd: workspace, env, stdio: "pipe" },
    );
  git("init", "--quiet", "--initial-branch=main");
  git("add", ".");
  git("commit", "--quiet", "-m", "Start");
  return workspace;
}
