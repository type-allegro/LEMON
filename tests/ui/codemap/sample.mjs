// The project of the approved screens (docs/design/app/data.js) as the host would send it, with
// what the agents do in it at 14:31, and this repository as a second one.
import { readFileSync } from "node:fs";
import { graphOf } from "../../../ui/pro/map/calc/graph.fixture.ts";
import { codeOf, flowImpact, flowUses, usesOf } from "../pro/code.ts";

export const ROOM = { w: 874, h: 551 };
const at = (clock) => {
  const [h, m] = clock.split(":").map(Number);
  return (h * 60 + m) * 60_000;
};
export const minutes = (from, now) => Math.round((now - from) / 60_000);
export { at };

const CODE = codeOf("w-expense-cli");
const OTHERS = CODE.others;

export const expense = (gone) => {
  const code = codeOf("w-expense-cli", new Set(gone ? [gone] : []));
  const tests = code.tests.map(([path]) => ({ path, result: "passed" }));
  return graphOf({ ...code, uses: usesOf(code), tests });
};
export const EXPENSE = { project: "expense-cli", others: OTHERS, room: ROOM };

const change = (path, status, added, removed) => ({ path, status, added, removed });
export const CHANGED = [
  change("src/budget.mjs", "added", 14, 0),
  change("src/commands/add.mjs", "modified", 5, 1),
  change("src/io/store.mjs", "modified", 9, 3),
  change("README.md", "modified", 0, 5),
];
export const CHANGED_LATER = [
  ...CHANGED,
  change("src/io/csv.mjs", "modified", 2, 1),
  change("src/core/dates.mjs", "modified", 4, 0),
  change("package.json", "modified", 1, 0),
  change("package-lock.json", "modified", 0, 0),
];

const work = (kind, who, since, until = null) => ({
  kind,
  who,
  since: at(since),
  until: until && at(until),
});
export const NOW = new Map([
  ["src/budget.mjs", work("wait", ["claude-code"], "14:29")],
  ["src/io/csv.mjs", work("wait", ["codex", "claude-code"], "14:30")],
  ["README.md", work("edit", ["cursor"], "14:25")],
  ["bench/report.mjs", work("run", ["codex"], "14:27")],
]);
export const CALM = new Map([
  ["src/budget.mjs", work("check", ["claude-code"], "14:34")],
  ["README.md", work("edit", ["cursor"], "14:25")],
  ["bench/report.mjs", work("run", ["codex"], "14:27")],
]);
export const AGO = new Map([
  ["src/commands/report.mjs", work("read", ["codex"], "14:08")],
  ["src/core/dates.mjs", work("read", ["claude-code"], "14:08", "14:08")],
  ["src/io/csv.mjs", work("edit", ["codex", "claude-code"], "13:52")],
]);
export const NEXT = new Set(["package.json", "package-lock.json"]);
export const RUN = { passed: 52, total: 52, at: at("14:24") };

/** What the host says of the reach of store.mjs. */
export const IMPACT = flowImpact(CODE, "src/io/store.mjs", null);
export const USED = flowUses(CODE, ["src/io/store.mjs"]);
export const CALLS = [
  { from: "src/commands/add.mjs", to: "src/budget.mjs", name: "budgetLeft", call: true },
  { from: "src/budget.mjs", to: "src/io/store.mjs", name: "readMonth", call: true },
];

const repository = JSON.parse(readFileSync(new URL("repository.json", import.meta.url), "utf8"));
export const REPOSITORY = {
  project: "lemonade",
  others: repository.others,
  room: ROOM,
  graph: graphOf({
    files: repository.files,
    uses: repository.uses.map(([a, b]) => [repository.files[a], repository.files[b]]),
    entries: repository.entries,
    tests: repository.tests.map((path) => ({ path, result: "passed" })),
    others: repository.others,
  }),
};

/** The lines of a change of the approved screens, `@14` for a jump, as `diffHunks` gives them. */
function hunksOf(lines, from) {
  const hunks = [];
  let next = from;
  let list = [];
  const end = () => {
    if (list.length) hunks.push({ start: list[0].line, end: next - 1, lines: list });
    list = [];
  };
  for (const line of lines) {
    if (line[0] === "@") {
      end();
      next = Number(line.slice(1));
      continue;
    }
    const type = line[0] === "+" ? "add" : line[0] === "-" ? "del" : "ctx";
    list.push({ type, line: next, text: line.slice(1) });
    if (type !== "del") next++;
  }
  end();
  return hunks;
}
const drafts = {};
new Function(
  "window",
  readFileSync(new URL("../../../docs/design/app/data.js", import.meta.url), "utf8"),
)(drafts);
const NO_MARK = { work: null, next: false, change: null, check: null, reach: null, later: null };
const sheet = (task, path, more = {}, pick = () => true) => {
  const file = drafts.CHANGES[task].files.find((one) => one.p === path);
  const all = hunksOf(file.d, file.from);
  let at = -1;
  const hunks = all
    .map((hunk) => ({ ...hunk, lines: hunk.lines.filter(() => pick(file.d[++at], at)) }))
    .filter(({ lines }) => lines.length > 0);
  const count = (sign) => file.d.filter((line) => line[0] === sign).length;
  return {
    path,
    hunks,
    change: { status: "modified", added: count("+"), removed: count("-") },
    mark: { ...NO_MARK, ...more },
  };
};
export const SHEETS = [
  // The lines the approved screen shows of them.
  sheet("budget", "src/commands/add.mjs", {}, (_, i) => i >= 5 && i <= 9),
  sheet("budget", "src/budget.mjs", { work: NOW.get("src/budget.mjs") }, (_, i) => i >= 4),
  sheet(
    "bench",
    "src/io/store.mjs",
    { work: work("edit", ["codex"], "14:20", "14:22") },
    (line, i) => line[0] === "+" && i < 11,
  ),
  {
    path: "package.json",
    hunks: hunksOf(['   "dependencies": {', '+    "date-fns": "^4.1.0"', "   }"], 14),
    change: { status: "modified", added: 1, removed: 0 },
    mark: { ...NO_MARK, next: true },
  },
];
/** Eleven changed files, among them one with a change of 90 lines and some without calls. */
export const MANY_SHEETS = [
  sheet("budget", "src/commands/add.mjs"),
  sheet("budget", "src/budget.mjs", { work: NOW.get("src/budget.mjs") }),
  sheet("bench", "src/io/store.mjs"),
  SHEETS[3],
  sheet("csv", "src/io/csv.mjs"),
  sheet("csv", "src/core/dates.mjs"),
  sheet("rename", "src/core/money.mjs"),
  sheet("rename", "src/report/table.mjs"),
  sheet("rename", "src/report/totals.mjs"),
  sheet("json", "src/commands/list.mjs"),
  {
    path: "src/report/long.mjs",
    hunks: [3, 60, 200].map((start) => ({
      start,
      end: start + 29,
      lines: Array.from({ length: 30 }, (_, i) => ({
        type: i < 2 || i > 27 ? "ctx" : "add",
        line: start + i,
        text:
          start === 200 && i === 9
            ? "  return money(rows[0].cents);"
            : `  rows.push(${start + i});`,
      })),
    })),
    change: { status: "modified", added: 78, removed: 0 },
    mark: null,
  },
];
const call = (from, to, name) => ({
  from: `src/${from}.mjs`,
  to: `src/${to}.mjs`,
  name,
  call: true,
});
export const MANY_CALLS = [
  ...CALLS,
  call("commands/add", "core/money", "money"),
  call("report/table", "core/money", "money"),
  call("report/totals", "core/money", "money"),
  call("report/long", "core/money", "money"),
  call("commands/list", "io/store", "readMonth"),
  call("commands/list", "report/table", "table"),
  call("io/csv", "core/dates", "isoDate"),
];

/** The large project of the approved screens: 48 folders and a square for each file. */
const SHOP = {
  catalog: {
    list: 9,
    detail: 11,
    search: 7,
    category: 5,
    stock: 6,
    price: 8,
    reviews: 7,
    images: 4,
  },
  orders: {
    cart: 10,
    checkout: 12,
    history: 5,
    shipping: 8,
    returns: 6,
    exchange: 4,
    notices: 5,
    receipts: 3,
  },
  payments: {
    card: 9,
    transfer: 6,
    wallets: 8,
    refunds: 7,
    coupons: 6,
    points: 5,
    payouts: 9,
    tax: 4,
  },
  members: {
    "sign-up": 7,
    "sign-in": 9,
    profile: 6,
    addresses: 4,
    grades: 3,
    roles: 6,
    leaving: 2,
    consent: 3,
  },
  admin: {
    overview: 6,
    products: 11,
    orders: 10,
    inquiries: 5,
    statistics: 8,
    staff: 4,
    banners: 3,
    logs: 4,
  },
  shared: { dates: 3, money: 2, language: 6, errors: 4, cache: 3, settings: 5, mail: 4, files: 5 },
};
const WORKED = {
  "payments/refunds": ["refund.ts", 2],
  "orders/shipping": ["tracking.ts", 5],
  "members/sign-in": ["session.ts", 6],
};
const shopFiles = Object.entries(SHOP).flatMap(([area, folders]) =>
  Object.entries(folders).flatMap(([folder, count]) => {
    const dir = `${area}/${folder}`;
    const [name, place] = WORKED[dir] ?? ["", -1];
    return Array.from({ length: count }, (_, i) =>
      i === place ? `src/${dir}/${name}` : `src/${dir}/${"abcdefghijklm"[i]}.ts`,
    );
  }),
);
export const SHOP_INPUT = {
  project: "shop-web",
  graph: graphOf({ files: shopFiles }),
  room: ROOM,
};
export const SHOP_WORK = new Map([
  ["src/payments/refunds/refund.ts", work("wait", ["claude-code"], "14:28")],
  ["src/orders/shipping/tracking.ts", work("edit", ["codex"], "14:11")],
  ["src/members/sign-in/session.ts", work("edit", ["cursor"], "14:22")],
]);
