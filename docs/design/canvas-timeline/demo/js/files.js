/* LEMON 시연 데모: 예시 프로젝트 expense-cli의 파일과 판(version)
   화면에 나오는 코드와 +/− 줄 수는 모두 여기 글에서 계산한다. 손으로 적은 줄 수는 없다. */
(function (root) {
  const LM = (root.LM = root.LM || {});
  const T = (s) => s.replace(/^\n/, '').replace(/\n$/, '').split('\n');

  /* 오늘 09:46 이전의 모습 (앞선 변경 두 개를 보이는 데만 쓴다) */
  const old = {
    'src/core/money.mjs': T(`
export function cents(text) {
  return Math.round(Number(text) * 100);
}

export function fmt(value) {
  return (value / 100).toFixed(2);
}`),
    'src/report/table.mjs': T(`
import { fmt } from "../core/money.mjs";

export function table(entries) {
  for (const e of entries) {
    console.log(e.date.padEnd(12) + fmt(e.cents).padStart(10) + "  " + e.category);
  }
}`),
    'src/commands/report.mjs': T(`
import { totals } from "../report/totals.mjs";
import { table } from "../report/table.mjs";
import { fmt } from "../core/money.mjs";

export async function report({ years = 1 }) {
  const groups = await totals(Number(years));
  table(groups);
}`),
    'src/commands/list.mjs': T(`
import { readMonth } from "../io/store.mjs";
import { table } from "../report/table.mjs";

export async function list({ month }) {
  const entries = await readMonth(month);
  table(entries);
}`),
    'test/list.test.mjs': T(`
import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./run.mjs";

test("list prints one line for each entry", async () => {
  const out = await run("list", "--month", "2026-11");
  assert.equal(out.trim().split("\\n").length, 3);
});

test("list pads the category", async () => {
  const out = await run("list", "--month", "2026-11");
  assert.match(out, /12\\.50  food/);
});

test("list says when a month is empty", async () => {
  const out = await run("list", "--month", "2020-01");
  assert.match(out, /No entries/);
});`),
    'package.json': T(`
{
  "name": "expense-cli",
  "version": "0.3.0",
  "description": "Record expenses from the terminal",
  "type": "module",
  "bin": {
    "expense": "./bin/cli.mjs"
  },
  "scripts": {
    "test": "node --test"
  },
  "engines": { "node": ">=20" },
  "dependencies": {
  }
}`),
  };

  /* 0.4 계획을 시작할 때(13:50)의 모습 */
  const base = {
    'bin/cli.mjs': T(`
#!/usr/bin/env node
import { parseArgs } from "node:util";
import { add } from "../src/commands/add.mjs";
import { importCsv } from "../src/commands/import.mjs";
import { list } from "../src/commands/list.mjs";
import { report } from "../src/commands/report.mjs";
import { cents } from "../src/core/money.mjs";
import { today } from "../src/core/dates.mjs";

const [name, ...rest] = process.argv.slice(2);
const options = {
  date: { type: "string" },
  json: { type: "boolean" },
  month: { type: "string" },
  years: { type: "string" },
};
const { values, positionals: args } = parseArgs({
  args: rest, options, allowPositionals: true,
});

const commands = {
  add: () => add({ cents: cents(args[0]), category: args[1], date: values.date ?? today() }),
  import: () => importCsv(args[0]),
  list: () => list(values),
  report: () => report(values),
};
await commands[name]();`),
    'src/commands/add.mjs': T(`
import { append } from "../io/store.mjs";

export async function add({ cents, category, date }) {
  await append({ cents, category, date });
  console.log("Added.");
}`),
    'src/commands/import.mjs': T(`
import { readFile } from "node:fs/promises";
import { append } from "../io/store.mjs";
import { parseCsv } from "../io/csv.mjs";

export async function importCsv(path) {
  const { entries, skipped } = parseCsv(await readFile(path, "utf8"));
  for (const entry of entries) await append(entry);
  console.log(\`Imported \${entries.length}, skipped \${skipped}.\`);
}`),
    'src/commands/list.mjs': T(`
import { readMonth } from "../io/store.mjs";
import { table } from "../report/table.mjs";

export async function list({ month, json }) {
  const entries = await readMonth(month);
  json ? console.log(JSON.stringify(entries, null, 2)) : table(entries);
}`),
    'src/commands/report.mjs': T(`
import { totals } from "../report/totals.mjs";
import { table } from "../report/table.mjs";
import { money } from "../core/money.mjs";

export async function report({ years = 1 }) {
  const groups = await totals(Number(years));
  table(groups);
}`),
    'src/core/dates.mjs': T(`
// A date is text such as "2026-11-30T23:10".
export function today() {
  return new Date().toISOString().slice(0, 16);
}

export function monthKey(date) {
  return new Date(date).toISOString().slice(0, 7);
}

export function monthsBack(count, from = new Date()) {
  return Array.from({ length: count }, (_, i) =>
    monthKey(new Date(from.getFullYear(), from.getMonth() - i, 1)));
}`),
    'src/core/money.mjs': T(`
export function cents(text) {
  return Math.round(Number(text) * 100);
}

export function money(value) {
  return (value / 100).toFixed(2);
}`),
    'src/io/csv.mjs': T(`
import { cents } from "../core/money.mjs";

const DATE = /date|booked/i;
const AMOUNT = /amount|value/i;
const CATEGORY = /category|type/i;

const cells = (line) =>
  line.match(/("([^"]|"")*"|[^,]*)(,|$)/g).slice(0, -1).map(unquote);

function unquote(cell) {
  return cell.replace(/,$/, "").replace(/^"|"$/g, "").replaceAll('""', '"');
}

function columns(head) {
  const at = (name) => head.findIndex((cell) => name.test(cell));
  return { date: at(DATE), amount: at(AMOUNT), category: at(CATEGORY) };
}

export function parseCsv(text) {
  const [head, ...lines] = text.trim().split(/\\r?\\n/).map(cells);
  const col = columns(head);
  const entries = [];
  let skipped = 0;
  for (const row of lines) {
    if (!row[col.amount]) { skipped += 1; continue; }
    entries.push({
      date: parseDate(row[col.date]),
      cents: cents(row[col.amount]),
      category: row[col.category] || "other",
    });
  }
  return { entries, skipped };
}

const parts = (text) => text.split("/").map(Number);

// The bank writes 03/04/2026. The app keeps 2026-04-03.
export function parseDate(text) {
  return new Date(text).toISOString().slice(0, 10);
}`),
    'src/io/store.mjs': T(`
import { appendFile, readFile } from "node:fs/promises";
import { monthKey } from "../core/dates.mjs";

const dir = process.env.EXPENSE_DIR ?? "data";
const fileOf = (key) => \`\${dir}/\${key}.jsonl\`;
const rows = (text) =>
  text.trim().split("\\n").map((line) => JSON.parse(line));

export async function readMonth(key) {
  return rows(await readFile(fileOf(key), "utf8"));
}

export async function append(entry) {
  await appendFile(fileOf(monthKey(entry.date)), \`\${JSON.stringify(entry)}\\n\`);
}

export const limitsFile = \`\${dir}/limits.json\`;

export async function readLimits() {
  return JSON.parse(await readFile(limitsFile, "utf8"));
}`),
    'src/report/table.mjs': T(`
import { money } from "../core/money.mjs";

export function table(entries) {
  for (const e of entries) {
    console.log(e.date.padEnd(12) + money(e.cents).padStart(10) + "  " + e.category);
  }
}`),
    'src/report/totals.mjs': T(`
import { monthsBack } from "../core/dates.mjs";
import { readMonth } from "../io/store.mjs";

const CATEGORIES = ["food", "coffee", "transit", "books", "home", "health", "gifts", "other"];

export async function totals(years) {
  const out = [];
  for (const category of CATEGORIES) {
    for (const key of monthsBack(years * 12)) {
      const month = await readMonth(key);
      const spent = month
        .filter((e) => e.category === category)
        .reduce((sum, e) => sum + e.cents, 0);
      out.push({ date: key, cents: spent, category });
    }
  }
  return out;
}`),
    'test/csv.test.mjs': T(`
import assert from "node:assert/strict";
import test from "node:test";
import { parseCsv, parseDate } from "../src/io/csv.mjs";

const csv = (...rows) => ["Date,Amount,Category", ...rows].join("\\n");

test("a quoted cell can hold a comma", () => {
  const { entries } = parseCsv(csv('25/12/2025,"1,20",food'));
  assert.equal(entries.length, 1);
});

test("a row without an amount is skipped", () => {
  const { entries, skipped } = parseCsv(csv("25/12/2025,,food"));
  assert.equal(entries.length, 0);
  assert.equal(skipped, 1);
});

test("an amount becomes cents", () => {
  const { entries } = parseCsv(csv("25/12/2025,12.50,food"));
  assert.equal(entries[0].cents, 1250);
});

test("a missing category becomes other", () => {
  const { entries } = parseCsv(csv("25/12/2025,12.50,"));
  assert.equal(entries[0].category, "other");
});
`),
    'test/list.test.mjs': T(`
import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./run.mjs";

test("list prints one line for each entry", async () => {
  const out = await run("list", "--month", "2026-11");
  assert.equal(out.trim().split("\\n").length, 3);
});

test("list pads the category", async () => {
  const out = await run("list", "--month", "2026-11");
  assert.match(out, /12\\.50  food/);
});

test("list says when a month is empty", async () => {
  const out = await run("list", "--month", "2020-01");
  assert.match(out, /No entries/);
});

test("list --json prints the entries as JSON", async () => {
  const out = await run("list", "--month", "2026-11", "--json");
  assert.equal(JSON.parse(out).length, 3);
});`),
    'package.json': T(`
{
  "name": "expense-cli",
  "version": "0.3.0",
  "description": "Record expenses from the terminal",
  "type": "module",
  "bin": {
    "expense": "./bin/cli.mjs"
  },
  "scripts": {
    "test": "node --test",
    "bench": "node bench/report.mjs"
  },
  "engines": { "node": ">=20" },
  "dependencies": {
  }
}`),
    'package-lock.json': T(`
{
  "name": "expense-cli",
  "version": "0.3.0",
  "lockfileVersion": 3,
  "requires": true,
  "packages": {
    "": {
      "name": "expense-cli",
      "version": "0.3.0",
      "engines": { "node": ">=20" }
    }
  }
}`),
    'README.md': T(`
# expense-cli

Record what you spend and see each month from the terminal.

## Install

    npm install -g expense-cli

## Use

    expense add 12.50 food
    expense add 3.20 coffee
    expense add 41 transit
    expense add 18 books --date 2026-11-02
    expense list
    expense list --all
    expense list --month 2026-11 --json
    expense report
    expense report --years 5
    expense import bank.csv

Amounts are kept in cents. Entries are kept in EXPENSE_DIR, or in data/.`),
  };

  const put = (lines, find, del, ...add) => { const i = lines.findIndex((l) => l === find || (find instanceof RegExp && find.test(l))); if (i < 0) throw new Error('줄 없음: ' + find); const out = lines.slice(); out.splice(i, del, ...add); return out; };
  const drop = (lines, ...bad) => lines.filter((l) => !bad.includes(l.trim()));
  const v = {};
  /* 월 예산 한도 */
  v['budget'] = T(`
import { monthKey } from "./core/dates.mjs";
import { readLimits, readMonth } from "./io/store.mjs";

// Cents left for this category in the month of date, or null without a limit.
export async function budgetLeft(category, date) {
  const limit = (await readLimits())[category];
  if (limit === undefined) return null;

  const month = await readMonth(monthKey(date));
  const spent = month
    .filter((e) => e.category === category)
    .reduce((sum, e) => sum + e.cents, 0);
  return limit - spent;
}`);
  v['add'] = T(`
import { append } from "../io/store.mjs";
import { budgetLeft } from "../budget.mjs";
import { money } from "../core/money.mjs";

export async function add({ cents, category, date }) {
  await append({ cents, category, date });
  const left = await budgetLeft(category, date);
  if (left === null || left >= 0) return console.log("Added.");
  console.log(\`Added. \${category} is \${money(-left)} over its limit.\`);
}`);
  const D = base['src/core/dates.mjs'];
  const KEY = '  return new Date(date).toISOString().slice(0, 7);';
  v['pkg.fns'] = put(base['package.json'], '  "dependencies": {', 1, '  "dependencies": {', '    "date-fns": "^4.1.0"');
  v['lock.fns'] = put(put(base['package-lock.json'], '      "engines": { "node": ">=20" }', 1, '      "dependencies": { "date-fns": "^4.1.0" },', '      "engines": { "node": ">=20" }'), '    }', 1, '    },', '    "node_modules/date-fns": {', '      "version": "4.1.0",', '      "resolved": "https://registry.npmjs.org/date-fns/-/date-fns-4.1.0.tgz",', '      "license": "MIT"', '    }');
  v['dates.fns'] = put(put(D, KEY, 1, '  return format(new Date(date), "yyyy-MM");'), D[0], 1, 'import { format } from "date-fns";', '', D[0]);
  v['dates.own'] = put(D, KEY, 1, '  const d = new Date(date);', '  const month = String(d.getMonth() + 1).padStart(2, "0");', '  return `${d.getFullYear()}-${month}`;');
  v['limit'] = T(`
import { writeFile } from "node:fs/promises";
import { money } from "../core/money.mjs";
import { limitsFile, readLimits } from "../io/store.mjs";

export async function limit({ category, cents }) {
  if (cents < 0) throw new Error("A limit cannot be negative.");
  const limits = await readLimits();
  limits[category] = cents;
  await writeFile(limitsFile, JSON.stringify(limits, null, 2));
  console.log(\`\${category} is limited to \${money(cents)} a month.\`);
}`);
  v['cli.limit'] = put(put(base['bin/cli.mjs'], 'import { list } from "../src/commands/list.mjs";', 0, 'import { limit } from "../src/commands/limit.mjs";'), '  list: () => list(values),', 0, '  limit: () => limit({ category: args[0], cents: cents(args[1]) }),');
  v['test.budget'] = T(`
import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./run.mjs";

test("add says how far over the limit it is", async () => {
  await run("limit", "food", "300");
  assert.match(await run("add", "312.40", "food"), /12\\.40 over/);
});

test("add stays quiet under the limit", async () => {
  assert.equal(await run("add", "3.20", "coffee"), "Added.\\n");
});

test("a category without a limit is not checked", async () => {
  assert.equal(await run("add", "900", "gifts"), "Added.\\n");
});

test("a limit cannot be negative", async () => {
  await assert.rejects(run("limit", "food", "-1"), /negative/);
});

test("an entry late on the last day stays in its month", async () => {
  await run("add", "310", "food", "--date", "2026-11-30T23:10");
  assert.match(await run("add", "1", "food", "--date", "2026-11-30"), /over/);
});`);
  /* 사용 설명 */
  v['readme.short'] = drop(base['README.md'], 'expense add 3.20 coffee', 'expense add 41 transit', 'expense add 18 books --date 2026-11-02', 'expense list --all', 'expense list --month 2026-11 --json', 'expense report --years 5');
  v['readme.limit'] = [...v['readme.short'].slice(0, -1), '## Limits', '', '    expense limit food 300', '    expense add 12.50 food', '', 'When a month goes over its limit, add prints how much it is over.', '', v['readme.short'][v['readme.short'].length - 1]];
  /* CSV 가져오기 */
  const C = base['src/io/csv.mjs']; const CI = put(C, 'import { cents } from "../core/money.mjs";', 0, 'import { isoDate } from "../core/dates.mjs";');
  const PD = '  return new Date(text).toISOString().slice(0, 10);';
  v['csv.cx'] = put(CI, PD, 1, '  const [d, m, y] = parts(text);', '  return isoDate(y, m, d);');
  v['csv.cc1'] = put(C, PD, 1, '  const [a, b, y] = parts(text);', '  const d = a > 12 ? new Date(y, b - 1, a)', '                   : new Date(y, a - 1, b);', '  return d.toISOString().slice(0, 10);');
  v['csv.cc2'] = put(put(CI, PD, 1, '  const [a, b, y] = parts(text);', '  return a > 12 ? isoDate(y, b, a)', '                : isoDate(y, a, b);'), '// The bank writes 03/04/2026. The app keeps 2026-04-03.', 1, '// The bank writes 03/04/2026. The app keeps 2026-03-04.');
  const ISO = ['export function isoDate(y, m, d) {', '  const two = (n) => String(n).padStart(2, "0");', '  return `${y}-${two(m)}-${two(d)}`;', '}', ''];
  const iso = (lines) => put(lines, /^export function monthsBack/, 0, ...ISO);
  v['dates.iso'] = iso(D); v['dates.fns.iso'] = iso(v['dates.fns']); v['dates.own.iso'] = iso(v['dates.own']);
  const CT = base['test/csv.test.mjs'];
  v['test.cx'] = [...CT, '', 'test("03/04/2026 is April 3", () => {', '  assert.equal(parseDate("03/04/2026"), "2026-04-03");', '  assert.equal(parseDate("25/12/2025"), "2025-12-25");', '});'];
  v['test.cc'] = [...CT, '', 'test("03/04/2026 is March 4", () => {', '  assert.equal(parseDate("03/04/2026"), "2026-03-04");', '  assert.equal(parseDate("25/12/2025"), "2025-12-25");', '});'];
  /* 보고서 속도 */
  const S = base['src/io/store.mjs'];
  v['store'] = put(put(S, 'export async function readMonth(key) {', 3, 'const months = new Map();', '', 'export function readMonth(key) {', '  if (!months.has(key)) {', '    months.set(key, readFile(fileOf(key), "utf8").then(rows));', '  }', '  return months.get(key);', '}'), /await appendFile/, 1, '  const key = monthKey(entry.date);', '  await appendFile(fileOf(key), `${JSON.stringify(entry)}\\n`).then(() => months.delete(key));');
  v['bench'] = T(`
import { totals } from "../src/report/totals.mjs";
import { table } from "../src/report/table.mjs";

const RUNS = 3;

// Seconds to build and print five years, measured RUNS times.
async function once() {
  const start = performance.now();
  table(await totals(5));
  return (performance.now() - start) / 1000;
}

const times = [];
for (let i = 0; i < RUNS; i += 1) times.push(await once());
const mean = times.reduce((sum, t) => sum + t, 0) / RUNS;
console.error(\`mean \${mean.toFixed(1)}s of \${RUNS} runs\`);`);
  v['table'] = T(`
import { money } from "../core/money.mjs";

const line = (e) =>
  e.date.padEnd(12) + money(e.cents).padStart(10) + "  " + e.category;

export function table(entries) {
  process.stdout.write(\`\${entries.map(line).join("\\n")}\\n\`);
}`);

  /* 줄 비교: 가장 긴 공통 부분. 결과 [표시, 옛 줄번호, 새 줄번호, 글] */
  const memo = new Map();
  function diff(a, b) {
    a = a || []; b = b || [];
    const k = a.join('\n') + '\u0000' + b.join('\n'); if (memo.has(k)) return memo.get(k);
    const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = []; let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) { out.push([' ', i + 1, j + 1, a[i]]); i++; j++; }
      else if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) { out.push(['-', i + 1, null, a[i]]); i++; }
      else { out.push(['+', null, j + 1, b[j]]); j++; }
    }
    if (memo.size > 600) memo.clear(); memo.set(k, out); return out;
  }
  const count = (d) => d.reduce((r, x) => { if (x[0] === '+') r.add++; else if (x[0] === '-') r.del++; return r; }, { add: 0, del: 0 });
  /* 고치는 도중의 모습: 바뀐 줄의 앞쪽 f 몫까지만 적용한다 */
  function partial(a, b, f) {
    if (f >= 1) return b; if (f <= 0) return a;
    const d = diff(a || [], b), total = d.filter((x) => x[0] !== ' ').length, take = Math.round(total * f); let k = 0; const out = [];
    for (const x of d) { if (x[0] === ' ') out.push(x[3]); else { k++; if (x[0] === '+') { if (k <= take) out.push(x[3]); } else if (k > take) out.push(x[3]); } }
    return out;
  }
  /* 화면에 보일 줄: 바뀐 곳 둘레 ctx줄. ctx=null이면 모두 */
  function hunk(d, ctx) {
    if (ctx == null) return d; const keep = new Set(); d.forEach((x, i) => { if (x[0] !== ' ') for (let k = i - ctx; k <= i + ctx; k++) keep.add(k); });
    const out = []; let gap = false; d.forEach((x, i) => { if (keep.has(i)) { if (gap && out.length) out.push(['@', null, null, '']); gap = false; out.push(x); } else gap = true; }); return out;
  }
  LM.repo = { old, base, v, diff, count, partial, hunk };
})(typeof window !== 'undefined' ? window : globalThis);
