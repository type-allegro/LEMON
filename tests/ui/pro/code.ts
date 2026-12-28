// The code of the made-up projects and who uses whom, as the host's index of it answers (`flow.*`,
// docs/desktop.md section 12.3): the files of the approved screens, with the functions their map and
// their properties name.
import type {
  FlowChecks,
  FlowGraph,
  FlowImpact,
  FlowMethods,
  FlowUse,
} from "../../../shared/flow.ts";
import type { Coded } from "../../../shared/journal.ts";
import { graphOf } from "../../../ui/pro/map/calc/graph.fixture.ts";
import { drafts } from "../drafts.ts";

export interface Code {
  /** The source files. */
  files: readonly string[];
  /** What each file takes from which other one. */
  used: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  entries: readonly string[];
  /** The files with tests, each with the file it imports; a test that starts the program has none. */
  tests: readonly (readonly [test: string, about: string | null])[];
  /** Everything that is no source. */
  others: readonly string[];
  /** What a person types, by the file that does it, as the host reads it from the code. */
  commands?: Readonly<Record<string, string>>;
  /** The groups of a very large project that are open, by the ID of their node. */
  opened?: readonly string[];
}

const EXPENSE: Code = {
  files: [
    "bin/cli.mjs",
    "bench/report.mjs",
    ...["add", "import", "list", "report"].map((name) => `src/commands/${name}.mjs`),
    ...["core/dates", "core/money", "io/csv", "io/store", "report/table", "report/totals"].map(
      (name) => `src/${name}.mjs`,
    ),
    "src/budget.mjs",
  ],
  used: {
    "bin/cli.mjs": {
      "src/commands/add.mjs": ["add"],
      "src/commands/import.mjs": ["importFile"],
      "src/commands/list.mjs": ["list"],
      "src/commands/report.mjs": ["report"],
    },
    "src/commands/add.mjs": {
      "src/budget.mjs": ["budgetLeft"],
      "src/io/store.mjs": ["append"],
      "src/core/money.mjs": ["money"],
    },
    "src/commands/import.mjs": {
      "src/io/csv.mjs": ["parseDate"],
      "src/io/store.mjs": ["append"],
    },
    "src/commands/list.mjs": {
      "src/io/store.mjs": ["readMonth"],
      "src/report/table.mjs": ["table"],
    },
    "src/commands/report.mjs": {
      "src/report/totals.mjs": ["totals"],
      "src/report/table.mjs": ["table"],
    },
    "src/report/totals.mjs": {
      "src/io/store.mjs": ["readMonth"],
      "src/core/money.mjs": ["money"],
    },
    "src/report/table.mjs": { "src/core/money.mjs": ["money"] },
    "src/budget.mjs": {
      "src/core/dates.mjs": ["monthKey"],
      "src/io/store.mjs": ["readMonth", "readLimits"],
    },
  },
  entries: ["bin/cli.mjs"],
  tests: [
    ["test/add.test.mjs", "src/commands/add.mjs"],
    ["test/cli.test.mjs", null],
    ["test/core.test.mjs", "src/core/dates.mjs"],
    ["test/csv.test.mjs", "src/io/csv.mjs"],
    ["test/import.test.mjs", "src/commands/import.mjs"],
    ["test/list.test.mjs", "src/commands/list.mjs"],
    ["test/report.test.mjs", "src/commands/report.mjs"],
    ["test/store.test.mjs", "src/io/store.mjs"],
  ],
  others: ["package-lock.json", "package.json", "README.md"],
  commands: Object.fromEntries(
    ["add", "import", "list", "report"].map((name) => [
      `src/commands/${name}.mjs`,
      `expense ${name}`,
    ]),
  ),
};

/** The files that work goes on in; the draft draws the others as squares without a name. */
const NAMED: Record<string, [place: number, name: string]> = {
  "payments/refunds": [2, "refund.ts"],
  "payments/coupons": [1, "coupon.ts"],
  "orders/shipping": [5, "tracking.ts"],
  "members/sign-in": [6, "session.ts"],
};
const SHOP: Code = {
  files: drafts.SHOP.flatMap(([area, folders]) =>
    folders.flatMap(([folder, count]) => {
      const dir = `${area}/${folder}`;
      const [place, name] = NAMED[dir] ?? [-1, ""];
      return Array.from({ length: count }, (_, i) =>
        i === place ? `src/${dir}/${name}` : `src/${dir}/${"abcdefghijklm"[i]}.ts`,
      );
    }),
  ),
  used: {},
  entries: [],
  tests: [
    ["test/refund.test.ts", "src/payments/refunds/refund.ts"],
    ["test/tracking.test.ts", "src/orders/shipping/tracking.ts"],
    ["test/session.test.ts", "src/members/sign-in/session.ts"],
    ["test/coupon.test.ts", "src/payments/coupons/coupon.ts"],
  ],
  others: ["apps/web/index.html", "schema.sql"],
};

const PARTS = ["admin", "billing", "delivery", "mail", "members", "reports", "search", "stock"];
/**
 * The shop beside what else its repository holds (section 14.9). There are too many files for the map
 * to draw each folder: the host makes groups of them, and the one that agents work in is open.
 */
const LARGE: Code = {
  ...SHOP,
  opened: ["c:src/"],
  files: [
    ...SHOP.files,
    ...PARTS.flatMap((part, i) =>
      ["api", "jobs", "model", "pages", "rules"]
        .slice(0, 3 + (i % 3))
        .flatMap((folder, k) =>
          Array.from(
            { length: 14 + ((i * 5 + k * 3) % 11) },
            (_, n) => `${part}/${folder}/${"abcdefghijklmnopqrstuvwxyz"[n]}.ts`,
          ),
        ),
    ),
  ],
  used: Object.fromEntries(
    PARTS.flatMap((part, i) => [
      [
        `${part}/api/a.ts`,
        { [`${part}/model/a.ts`]: ["load"], [`${PARTS[(i * 3 + 1) % 8]}/model/b.ts`]: ["find"] },
      ],
      [`${part}/jobs/a.ts`, { [`${part}/model/b.ts`]: ["save"] }],
    ]),
  ),
};

const EMPTY: Code = { files: [], used: {}, entries: [], tests: [], others: [] };

const CODE: Record<string, Code> = { "w-expense-cli": EXPENSE, "w-shop-web": SHOP, large: LARGE };

/** Where a function begins, as the drafts have it; the others stand at the top of their file. */
const LINES: Record<string, number> = {
  ...{ readMonth: 11, append: 18, readLimits: 25, budgetLeft: 5, add: 5, list: 4 },
  ...{ money: 3, parseDate: 40, monthKey: 15 },
};
const lineOf = (symbol: string) => LINES[symbol] ?? 1;

/** The code of a project without the files that are not there yet. */
export function codeOf(project: string, gone: ReadonlySet<string> = new Set()): Code {
  const code = CODE[project] ?? EMPTY;
  const here = (path: string) => !gone.has(path);
  return {
    ...code,
    files: code.files.filter(here),
    others: code.others.filter(here),
    used: Object.fromEntries(
      Object.entries(code.used)
        .filter(([from]) => here(from))
        .map(([from, taken]) => [
          from,
          Object.fromEntries(Object.entries(taken).filter(([to]) => here(to))),
        ]),
    ),
  };
}

/** `[from, to]` for each pair of files of which one uses the other. */
export const usesOf = ({ used }: Code): [string, string][] =>
  Object.entries(used).flatMap(([from, taken]) =>
    Object.keys(taken).map((to): [string, string] => [from, to]),
  );

/** The newest check that ended, and what was changed after it. */
export interface Checked {
  event: number;
  began: number;
  at: number;
  /** The files with tests that failed. */
  failed: readonly string[];
  /** When a file was changed last. */
  changed: ReadonlyMap<string, number>;
}

const said = (code: string, args: Coded["args"], text: string): Coded => ({ code, args, text });

/** Each file with the files that lead to it, itself among them. */
function reached(start: string, next: (path: string) => string[]): Map<string, number> {
  const found = new Map([[start, 0]]);
  for (const [path, distance] of found)
    for (const other of next(path)) if (!found.has(other)) found.set(other, distance + 1);
  return found;
}
const usedBy = (code: Code) => (path: string) =>
  Object.keys(code.used).filter((from) => code.used[from]?.[path] !== undefined);
const usesFrom = (code: Code) => (path: string) => Object.keys(code.used[path] ?? {});

function checksOf(code: Code, checked: Checked): FlowChecks {
  const { event, began, at, failed, changed } = checked;
  const covered = new Map<string, FlowChecks["nodes"][number]["state"]>();
  for (const [test, about] of code.tests) {
    if (about === null) continue;
    const bad = failed.includes(test);
    for (const path of reached(about, usesFrom(code)).keys()) {
      if (bad ? path === about : !covered.has(path)) covered.set(path, bad ? "failed" : "passed");
    }
  }
  const nodes = [...covered].map(([path, state]): FlowChecks["nodes"][number] => {
    const later = (changed.get(path) ?? 0) > at;
    return {
      node: `f:${path}`,
      state: later ? "stale" : state,
      text: later
        ? said("flow.overlay.checksStale", { time: at }, "Not run since the last change")
        : state === "failed"
          ? said("flow.overlay.checksFailed", { count: 1 }, "1 check failed")
          : said("flow.overlay.checksPassed", {}, "Tests pass"),
      at,
      check: event,
    };
  });
  const files = code.tests.map(([path]) => ({
    path,
    result: failed.includes(path) ? ("failed" as const) : ("passed" as const),
    check: event,
    began,
  }));
  return {
    seq: 1,
    nodes,
    tests: [{ node: "t:test/", files, since: null }],
    began: { [event]: began },
  };
}

export function flowGraph(code: Code, checked: Checked | null): FlowGraph {
  const failed = new Set(checked?.failed);
  const resultOf = (path: string): "passed" | "failed" | "not-run" =>
    !checked ? "not-run" : failed.has(path) ? "failed" : "passed";
  const tests = code.tests.map(([path]) => ({
    path,
    result: resultOf(path),
  }));
  return {
    ...graphOf({ ...code, uses: usesOf(code), tests }),
    others: [...code.others],
    ...(checked && { checks: checksOf(code, checked) }),
  };
}

/** What the files of `paths` take from others, and others from them. */
export const flowUses = ({ used }: Code, paths: readonly string[]): FlowUse[] =>
  Object.entries(used).flatMap(([from, taken]) =>
    Object.entries(taken).flatMap(([to, names]) =>
      paths.includes(from) || paths.includes(to)
        ? names.map((symbol): FlowUse => ({ from, to, symbol, kind: "function" }))
        : [],
    ),
  );

/** The same with what the host says for a scope, from the lines the changes wrote into each file. */
export const between = (
  uses: readonly FlowUse[],
  written: (path: string) => readonly string[],
): FlowUse[] =>
  uses.map((use) => {
    const calls = written(use.from).some(
      (line) => !line.startsWith("import ") && new RegExp(`\\b${use.symbol}\\b`).test(line),
    );
    const defines = new RegExp(`\\b(?:function|const|class) ${use.symbol}\\b`);
    return { ...use, changed: calls && written(use.to).some((line) => defines.test(line)) };
  });

/** Who uses some files, directly or not, and which tests lead to them. The first is the start. */
export function flowImpact(
  code: Code,
  paths: readonly string[],
  checked: Checked | null,
): FlowImpact {
  const [path = ""] = paths;
  const files = new Map<string, number>();
  for (const one of paths)
    for (const [file, distance] of reached(one, usedBy(code)))
      files.set(file, Math.min(distance, files.get(file) ?? Infinity));
  const chain = [...files.keys()].map((from): FlowImpact["chain"][number] => {
    const to = usesFrom(code)(from).find((next) => files.has(next)) ?? path;
    return {
      path: from,
      symbol: null,
      how:
        from === path
          ? said("flow.impact.how.change", { symbol: path }, `The change: ${path}`)
          : said("flow.impact.how.imports", { path: to, to }, `imports ${to}`),
      entry: code.entries.includes(from),
    };
  });
  const tests = code.tests.flatMap(([test, about]): FlowImpact["tests"] => {
    const distance = about === null ? undefined : files.get(about);
    if (distance === undefined) return [];
    const stale = checked !== null && (checked.changed.get(path) ?? 0) > checked.at;
    return [
      {
        path: test,
        covers:
          distance === 0
            ? said("flow.impact.covers.imports", { path }, `imports ${path}`)
            : said(
                "flow.impact.covers.reaches",
                { path, count: distance },
                `reaches ${path} through ${distance} file${distance === 1 ? "" : "s"}`,
              ),
        result: !checked
          ? said("flow.impact.result.notRun", {}, "not run since the change")
          : stale
            ? said(
                "flow.impact.result.stale",
                { path, time: checked.changed.get(path)! },
                `not run since ${path} changed`,
              )
            : checked.failed.includes(test)
              ? said("flow.impact.result.failed", { time: checked.at }, "failed")
              : said("flow.impact.result.passed", { time: checked.at }, "passed"),
      },
    ];
  });
  return {
    level: "file",
    start: { path, symbol: null },
    chain,
    files: [...files]
      .filter(([, d]) => d > 0)
      .map(([file, distance]) => ({ path: file, distance })),
    modules: [],
    tests,
    decisions: [],
    decisionDetails: [],
    episodes: [],
    changedBy: [],
    entries: code.entries.filter((entry) => files.has(entry)),
    commands: Object.entries(code.commands ?? {})
      .filter(([file]) => files.has(file))
      .map(([, name]) => ({ name, entry: code.entries[0]!, framework: "commander" as const })),
    inferences: [],
    run: tests.length > 0 ? [`npm test -- ${tests.map((test) => test.path).join(" ")}`] : [],
    notReached: [],
    depth: 8,
  };
}

/** The files and functions the finder shows: a file's own functions after everything with the word. */
export function flowFind(code: Code, query: string): FlowMethods["flow.find"]["result"]["matches"] {
  const word = query.trim().toLowerCase();
  if (word === "") return [];
  const all = [...code.files, ...code.tests.map(([test]) => test)];
  const files = all.filter((path) => path.slice(path.lastIndexOf("/") + 1).includes(word));
  const names = new Map<string, Set<string>>();
  for (const { to, symbol } of flowUses(code, code.files))
    names.set(to, (names.get(to) ?? new Set()).add(symbol));
  const functions = [...names].flatMap(([path, symbols]) =>
    [...symbols]
      .filter((symbol) => files.includes(path) || symbol.toLowerCase().includes(word))
      .map((symbol) => ({ node: `f:${path}`, path, symbol, line: lineOf(symbol) }))
      .sort((a, b) => a.line - b.line),
  );
  return [
    ...files.map((path) => ({ node: `f:${path}`, path, symbol: null, line: null })),
    ...functions,
  ];
}
