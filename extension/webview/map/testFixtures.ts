// Synthetic fixtures and helpers for the Project Map unit tests (P1-P6, P12-P14).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FlowEdge, FlowGraph, FlowNode, FlowNodeResult } from "../../src/shared/flow";
import type { FromWebview, MapOverlays, MapTabState } from "../../src/shared/messages";
import type { PageApi, PageSignal } from "../App";
import { setCatalog } from "../l10n";

const read = (file: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension/webview/l10n", file), "utf8")) as Record<
    string,
    string
  >;
/** The areas the map reads: the titles of sessions are the session window's. */
const catalogOf = (lang: "en" | "ko") =>
  Object.assign({}, ...["session", "impact", "map"].map((area) => read(`${area}.${lang}.json`)));
const catalogs = { en: catalogOf("en"), ko: catalogOf("ko") };

export function loadMapCatalog(lang: "en" | "ko" = "en"): void {
  setCatalog(lang, catalogs[lang], { find: "Ctrl+F" });
}

export function makeApi(): PageApi & { posted: FromWebview[]; saved: unknown[] } {
  const posted: FromWebview[] = [];
  const saved: unknown[] = [];
  return {
    posted,
    saved,
    postMessage: (m) => posted.push(m),
    getState: () => saved[saved.length - 1],
    setState: (s) => saved.push(s),
  };
}

export function makeBus() {
  const listeners = new Set<(s: PageSignal) => void>();
  return {
    subscribe: (fn: (s: PageSignal) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit: (s: PageSignal) => {
      for (const fn of [...listeners]) fn(s);
    },
  };
}

export const NOW = 1_766_000_000_000;

export function makeNode(
  partial: Partial<FlowNode> & Pick<FlowNode, "id" | "level" | "name">,
): FlowNode {
  return {
    path: partial.path ?? partial.name,
    language: "ts",
    entry: null,
    face: null,
    files: 1,
    modules: 0,
    lines: 40,
    unresolved: 0,
    parent: null,
    openable: false,
    open: false,
    tests: null,
    ...partial,
  };
}

/** Synthetic expense-cli graph matching `map-modules-*.png`. */
export function expenseModulesGraph(): FlowGraph {
  return {
    revision: 4,
    level: "module",
    nodes: [
      makeNode({
        id: "d:src/",
        level: "folder",
        path: "src",
        name: "src",
        files: 17,
        modules: 5,
        openable: true,
        open: true,
      }),
      makeNode({
        id: "f:bin/cli.ts",
        level: "file",
        path: "bin/cli.ts",
        name: "cli.ts",
        entry: "package.json bin",
        files: 1,
      }),
      makeNode({
        id: "m:src/commands/",
        level: "module",
        path: "src/commands",
        name: "commands",
        files: 6,
        parent: "d:src/",
        openable: true,
      }),
      makeNode({
        id: "m:src/budget/",
        level: "module",
        path: "src/budget",
        name: "budget",
        files: 2,
        parent: "d:src/",
        openable: true,
      }),
      makeNode({
        id: "m:src/report/",
        level: "module",
        path: "src/report",
        name: "report",
        files: 2,
        parent: "d:src/",
        openable: true,
      }),
      makeNode({
        id: "m:src/core/",
        level: "module",
        path: "src/core",
        name: "core",
        files: 4,
        parent: "d:src/",
        openable: true,
      }),
      makeNode({
        id: "m:src/io/",
        level: "module",
        path: "src/io",
        name: "io",
        files: 3,
        parent: "d:src/",
        openable: true,
      }),
      makeNode({
        id: "t:test/",
        level: "tests",
        path: "test",
        name: "test",
        files: 6,
        tests: [
          { path: "test/budget.test.ts", result: "passed" },
          { path: "test/report.test.ts", result: "failed" },
          { path: "test/cli.test.ts", result: "not-run" },
        ],
      }),
      makeNode({
        id: "o:/",
        level: "other",
        path: "",
        name: "Other files",
        language: null,
        face: "README.md",
        files: 7,
      }),
    ],
    edges: [
      {
        from: "f:bin/cli.ts",
        to: "m:src/commands/",
        kinds: ["import"],
        count: 1,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "m:src/commands/",
        to: "m:src/budget/",
        kinds: ["import"],
        count: 2,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "m:src/commands/",
        to: "m:src/report/",
        kinds: ["import"],
        count: 1,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "m:src/commands/",
        to: "m:src/core/",
        kinds: ["import"],
        count: 3,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "m:src/commands/",
        to: "m:src/io/",
        kinds: ["import"],
        count: 1,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "m:src/budget/",
        to: "m:src/core/",
        kinds: ["import"],
        count: 1,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "m:src/report/",
        to: "m:src/core/",
        kinds: ["import"],
        count: 1,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "m:src/core/",
        to: "m:src/io/",
        kinds: ["import"],
        count: 1,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "t:test/",
        to: "m:src/budget/",
        kinds: ["import"],
        count: 1,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "t:test/",
        to: "m:src/report/",
        kinds: ["import"],
        count: 1,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "t:test/",
        to: "m:src/commands/",
        kinds: ["import"],
        count: 1,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "t:test/",
        to: "m:src/core/",
        kinds: ["import"],
        count: 1,
        typeOnly: false,
        cfg: false,
      },
    ],
    entries: ["bin/cli.ts"],
    layers: {
      "f:bin/cli.ts": 0,
      "m:src/commands/": 1,
      "m:src/budget/": 2,
      "m:src/report/": 2,
      "m:src/core/": 3,
      "m:src/io/": 4,
    },
    clusters: [],
    excluded: { patterns: ["node_modules", "dist"], files: 0 },
    indexing: null,
    read: NOW - 200,
  };
}

/** Synthetic clustered monorepo graph matching `map-clusters-*.png`. */
export function clusteredGraph(openBudget = true): FlowGraph {
  const nodes: FlowNode[] = [
    makeNode({
      id: "f:apps/cli/bin/cli.ts",
      level: "file",
      path: "apps/cli/bin/cli.ts",
      name: "cli.ts",
      entry: "package.json bin",
      parent: "c:apps/cli/",
    }),
    makeNode({
      id: "f:apps/api/src/server.ts",
      level: "file",
      path: "apps/api/src/server.ts",
      name: "server.ts",
      entry: "package.json main",
      parent: "c:apps/api/",
    }),
    makeNode({
      id: "c:apps/cli/",
      level: "cluster",
      path: "apps/cli",
      name: "apps/cli",
      files: 412,
      modules: 3,
      openable: true,
      open: false,
    }),
    makeNode({
      id: "c:apps/api/",
      level: "cluster",
      path: "apps/api",
      name: "apps/api",
      files: 2830,
      modules: 14,
      openable: true,
      open: false,
    }),
    makeNode({
      id: "c:packages/budget/",
      level: "cluster",
      path: "packages/budget",
      name: "packages/budget",
      files: 220,
      modules: 4,
      openable: true,
      open: openBudget,
    }),
    makeNode({
      id: "c:packages/ledger/",
      level: "cluster",
      path: "packages/ledger",
      name: "packages/ledger",
      files: 540,
      modules: 8,
      openable: true,
      open: false,
    }),
    makeNode({
      id: "c:packages/shared/",
      level: "cluster",
      path: "packages/shared",
      name: "packages/shared",
      files: 640,
      modules: 10,
      openable: true,
      open: false,
    }),
    makeNode({
      id: "c:~smaller/",
      level: "cluster",
      path: "",
      name: "9 smaller folders",
      face: "tools, scripts, docs…",
      files: 400,
      modules: 9,
      openable: true,
      open: false,
    }),
  ];
  if (openBudget) {
    nodes.push(
      makeNode({
        id: "m:packages/budget/limits/",
        level: "module",
        path: "packages/budget/limits",
        name: "limits",
        files: 12,
        parent: "c:packages/budget/",
        openable: true,
      }),
      makeNode({
        id: "m:packages/budget/alerts/",
        level: "module",
        path: "packages/budget/alerts",
        name: "alerts",
        files: 8,
        parent: "c:packages/budget/",
        openable: true,
      }),
    );
  }
  return {
    revision: 9,
    level: "cluster",
    nodes,
    edges: [
      {
        from: "c:apps/api/",
        to: openBudget ? "m:packages/budget/limits/" : "c:packages/budget/",
        kinds: ["import"],
        count: 64,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "c:apps/cli/",
        to: openBudget ? "m:packages/budget/limits/" : "c:packages/budget/",
        kinds: ["import"],
        count: 38,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "c:apps/api/",
        to: "c:packages/ledger/",
        kinds: ["import"],
        count: 214,
        typeOnly: false,
        cfg: false,
      },
      {
        from: "c:packages/ledger/",
        to: "c:packages/shared/",
        kinds: ["import"],
        count: 96,
        typeOnly: false,
        cfg: false,
      },
    ],
    entries: ["apps/cli/bin/cli.ts", "apps/api/src/server.ts"],
    layers: {
      "f:apps/cli/bin/cli.ts": 0,
      "f:apps/api/src/server.ts": 0,
      "c:apps/cli/": 1,
      "c:apps/api/": 1,
      ...(openBudget
        ? { "m:packages/budget/limits/": 2, "m:packages/budget/alerts/": 2 }
        : { "c:packages/budget/": 2 }),
      "c:packages/ledger/": 2,
      "c:packages/shared/": 3,
      "c:~smaller/": 3,
    },
    clusters: [
      { node: "c:apps/cli/", files: 412, modules: 3, opened: null },
      { node: "c:apps/api/", files: 2830, modules: 14, opened: null },
      {
        node: "c:packages/budget/",
        files: 220,
        modules: 4,
        opened: openBudget
          ? { code: "flow.cluster.opened.agent", args: {}, text: "Opened: an agent works here" }
          : null,
      },
      { node: "c:packages/ledger/", files: 540, modules: 8, opened: null },
      { node: "c:packages/shared/", files: 640, modules: 10, opened: null },
      { node: "c:~smaller/", files: 400, modules: 9, opened: null },
    ],
    excluded: { patterns: ["node_modules", "dist", "generated"], files: 41_220 },
    indexing: null,
    read: NOW - 400,
  };
}

export function richOverlays(): MapOverlays {
  return {
    editing: [{ node: "m:src/commands/", tool: "claude-code", at: NOW - 1000, lines: [28, 30] }],
    reading: [{ node: "m:src/budget/", tool: "claude-code", at: NOW - 2000 }],
    path: {
      tool: "claude-code",
      session: 14,
      episode: 14,
      nodes: ["f:bin/cli.ts", "m:src/commands/", "m:src/budget/", "t:test/", "m:src/commands/"],
    },
    checks: [
      {
        node: "m:src/commands/",
        state: "stale",
        text: {
          code: "flow.overlay.checksStale",
          args: { time: NOW - 60_000 },
          text: "Checks stale since 05:40",
        },
      },
      {
        node: "m:src/budget/",
        state: "passed",
        text: { code: "flow.overlay.checksPassed", args: {}, text: "Tests pass" },
      },
      {
        node: "m:src/report/",
        state: "failed",
        text: { code: "flow.overlay.checksFailed", args: { count: 2 }, text: "2 checks failed" },
      },
    ],
    decisions: [
      { node: "m:src/budget/", decided: 0, assumptions: 1 },
      { node: "m:src/report/", decided: 1, assumptions: 0 },
      { node: "m:src/core/", decided: 2, assumptions: 0 },
    ],
    changed: [
      {
        node: "m:src/budget/",
        text: { code: "map.changed.delta", args: { added: 52, removed: 0 }, text: "+52 −0" },
      },
    ],
    runs: [
      {
        node: "m:src/io/",
        run: 7,
        tool: "codex",
        text: {
          code: "flow.overlay.runEditing",
          args: { run: 7, tool: "Codex", path: "csv.ts" },
          text: "Run #7: Codex editing csv.ts",
        },
      },
    ],
    desktop: [{ node: "o:/", tool: "cursor" }],
    approvals: ["m:src/commands/"],
  };
}

export function budgetNodeResult(): FlowNodeResult {
  return {
    node: makeNode({
      id: "m:src/budget/",
      level: "module",
      path: "src/budget",
      name: "budget",
      files: 2,
      parent: "d:src/",
      openable: true,
    }),
    imports: ["m:src/core/"],
    importers: ["m:src/commands/"],
    files: ["src/budget/limits.ts", "src/budget/alerts.ts"],
    overlays: [
      {
        kind: "reading",
        tool: "claude-code",
        session: 14,
        episode: 14,
        text: {
          code: "flow.overlay.reading",
          args: { tool: "Claude Code", path: "limits.ts", time: NOW - 2000 },
          text: "Claude Code read limits.ts at 05:38",
        },
        at: NOW - 2000,
      },
    ],
    changes: [
      {
        path: "src/budget/limits.ts",
        tree: "",
        status: "added",
        added: 52,
        removed: 0,
        base: null,
        head: 101,
        edits: [],
        verification: {
          then: "passed",
          now: "passed",
          text: { code: "flow.change.verification.passed", args: {}, text: "Passed" },
        },
        confidence: {
          level: "exact",
          percent: null,
          reason: {
            code: "flow.change.confidence.recorded",
            args: { tool: "Claude Code" },
            text: "Recorded by Claude Code",
          },
        },
        revertable: true,
      },
    ],
    impact: {
      level: "module",
      start: { path: "src/budget/limits.ts", symbol: null },
      chain: [],
      files: [{ path: "src/commands/add.ts", distance: 1 }],
      modules: [{ node: "m:src/commands/", distance: 1 }],
      tests: [
        {
          path: "test/budget.test.ts",
          covers: {
            code: "flow.impact.covers.imports",
            args: { path: "limits.ts" },
            text: "imports limits.ts",
          },
          result: {
            code: "flow.impact.result.passed",
            args: { time: NOW - 60_000 },
            text: "passed",
          },
        },
      ],
      decisions: [1],
      episodes: [14],
      entries: ["bin/cli.ts"],
      commands: [
        { name: "expense add", entry: "bin/cli.ts", framework: "commander" },
        { name: "expense import", entry: "bin/cli.ts", framework: "commander" },
      ],
      inferences: [],
      run: ["npm test -- budget cli csv"],
      notReached: [],
      depth: 5,
    },
    why: {
      episodes: [
        {
          id: 14,
          number: 14,
          workspace: "ws-expense",
          session: 14,
          actor: "claude-code",
          title: "warn me when a category goes over its monthly limit",
          instruction: 1,
          via: "lemon",
          state: "running",
          started: NOW - 120_000,
          ended: null,
          counts: { edits: 2, commands: 1, failures: 0 },
          verification: { state: "passed", checks: [] },
          seq: 14,
        },
      ],
      steps: [
        {
          id: 3,
          session: 14,
          episode: 14,
          at: NOW - 60_000,
          kind: "plan",
          text: "Step 3 of 5: check the monthly limit when an expense is added.",
          textCode: null,
          provenance: "claim",
          source: "todo",
          kindBy: "agent",
          status: "in_progress",
          items: [],
          events: [],
          supersedes: null,
          seq: 3,
        },
      ],
      decisions: [
        {
          id: 7,
          number: 7,
          workspace: "ws-expense",
          key: "limit reset",
          value: "Limits reset on the 1st of each month, local time.",
          status: "assumption",
          actor: "claude-code",
          session: 14,
          episode: 14,
          event: 10,
          rationale: null,
          paths: ["src/budget/limits.ts"],
          supersedes: null,
          replacedBy: null,
          created: NOW - 90_000,
          confirmed: null,
          seq: 10,
        },
      ],
    },
  };
}

export function makeTabState(overrides: Partial<MapTabState> = {}): MapTabState {
  return {
    now: NOW,
    host: "local",
    workspace: { id: "ws-expense", root: "/tmp/expense-cli", name: "expense-cli", seq: 1 },
    graph: expenseModulesGraph(),
    overlays: richOverlays(),
    selected: "m:src/budget/",
    node: budgetNodeResult(),
    toggles: { path: true, checks: true, decisions: true },
    activity: "hour",
    find: null,
    notice: null,
    ...overrides,
  };
}

/**
 * A synthetic clustered workspace shaped like the one the cluster screenshots use (six packages
 * `packages/<name>` of 73 files, each with an entry `packages/<name>/index.js` named by its
 * `package.json` main, the entries requiring each other, one smaller folder no entry reaches and
 * two `Other files` nodes), with the layers the host gives it: the entry files are their own nodes,
 * so an entry another entry requires sits a layer lower (P1-16, P2-8).
 */
export function ledgerSuiteGraph(): FlowGraph {
  const names = ["app", "api", "auth", "billing", "notify", "shared"];
  const requires: Record<string, string[]> = {
    app: ["api", "auth"],
    api: ["billing", "shared"],
    auth: ["shared"],
    billing: ["notify", "shared"],
    notify: ["shared"],
    shared: [],
  };
  const edge = (from: string, to: string, count = 1) => ({
    from,
    to,
    kinds: ["require" as const],
    count,
    typeOnly: false,
    cfg: false,
  });
  const nodes: FlowNode[] = [];
  const edges: FlowGraph["edges"] = [];
  for (const name of names) {
    const cluster = `c:packages/${name}/`;
    nodes.push(
      makeNode({
        id: `f:packages/${name}/index.js`,
        level: "file",
        path: `packages/${name}/index.js`,
        name: "index.js",
        language: "js",
        entry: "package.json main",
        parent: cluster,
      }),
      makeNode({
        id: cluster,
        level: "cluster",
        path: `packages/${name}`,
        name: `packages/${name}`,
        language: "js",
        files: name === "billing" ? 73 : 72,
        modules: 1,
        openable: true,
      }),
    );
    edges.push(edge(`f:packages/${name}/index.js`, cluster));
    for (const dep of requires[name]!) {
      edges.push(edge(`f:packages/${name}/index.js`, `f:packages/${dep}/index.js`));
    }
  }
  edges.push(edge("c:packages/billing/", "f:packages/shared/index.js"));
  nodes.push(
    makeNode({
      id: "c:~smaller/",
      level: "cluster",
      path: "",
      name: "1 smaller folder",
      language: "js",
      face: "scripts",
      files: 1,
      modules: 1,
      openable: true,
    }),
    makeNode({
      id: "o:/",
      level: "other",
      path: "",
      name: "Other files",
      language: null,
      face: "package.json",
      files: 1,
    }),
    makeNode({
      id: "o:.claude/",
      level: "other",
      path: ".claude",
      name: "Other files",
      language: null,
      face: ".claude/settings.json",
      files: 2,
    }),
  );
  return {
    revision: 3,
    level: "cluster",
    nodes,
    edges,
    entries: names.map((name) => `packages/${name}/index.js`),
    layers: {
      "f:packages/app/index.js": 0,
      "c:packages/app/": 1,
      "f:packages/api/index.js": 1,
      "f:packages/auth/index.js": 1,
      "c:packages/api/": 2,
      "c:packages/auth/": 2,
      "f:packages/billing/index.js": 2,
      "c:packages/billing/": 3,
      "f:packages/notify/index.js": 3,
      "c:packages/notify/": 4,
      "f:packages/shared/index.js": 4,
      "c:packages/shared/": 5,
      "c:~smaller/": 0,
    },
    clusters: [
      ...names.map((name) => ({
        node: `c:packages/${name}/`,
        files: name === "billing" ? 73 : 72,
        modules: 1,
        opened: null,
      })),
      { node: "c:~smaller/", files: 1, modules: 1, opened: null },
    ],
    excluded: { patterns: ["generated/**", "dist/**"], files: 6 },
    indexing: null,
    read: NOW - 400,
  };
}

/**
 * A layer the pass up reorders (section 12.6): e uses a, b and c, so the pass down leaves them in
 * key order. Below them y is used by a, x by a and c, z by b and c: the pass down puts them y, x,
 * z. b uses only z, at the right end, and c uses x and z: the pass up moves b right of c, toward
 * what it uses. `name` gives a node its label (all of one length keeps the tab's boxes alike).
 */
export function pulledGraph(name: (n: string) => string = (n) => n): FlowGraph {
  const layers: Record<string, number> = { e: 0, a: 1, b: 1, c: 1, x: 2, y: 2, z: 2 };
  const pairs = [
    ["e", "a"],
    ["e", "b"],
    ["e", "c"],
    ["a", "y"],
    ["a", "x"],
    ["c", "x"],
    ["b", "z"],
    ["c", "z"],
  ];
  return {
    ...expenseModulesGraph(),
    nodes: Object.keys(layers).map((n) =>
      makeNode({ id: `m:${n}/`, level: "module", path: n, name: name(n) }),
    ),
    edges: pairs.map(([from, to]) => ({
      from: `m:${from}/`,
      to: `m:${to}/`,
      kinds: ["import" as const],
      count: 1,
      typeOnly: false,
      cfg: false,
    })),
    entries: [],
    layers: Object.fromEntries(Object.entries(layers).map(([n, l]) => [`m:${n}/`, l])),
  };
}

/** A box of a made-up graph: `f:src/a.ts`, `m:src/`, `d:src/`. */
type Spec = {
  id: string;
  parent: string | null;
  level: FlowNode["level"];
  open?: boolean;
  layer?: number;
};

function graphOf(specs: readonly Spec[], links: readonly [string, string][]): FlowGraph {
  const layers: Record<string, number> = {};
  const nodes: FlowNode[] = specs.map((s) => {
    const path = s.id.slice(2).replace(/\/$/, "");
    if (!s.open) layers[s.id] = s.layer ?? 0;
    return makeNode({
      id: s.id,
      level: s.level,
      path,
      name: path.split("/").pop()!,
      parent: s.parent,
      open: s.open ?? false,
      entry: s.id === "f:app/src/main.ts" ? "main" : null,
    });
  });
  const edges = links.map(([from, to]): FlowEdge => ({
    from,
    to,
    kinds: ["import"],
    count: 1,
    typeOnly: false,
    cfg: false,
  }));
  return { ...expenseModulesGraph(), level: "file", nodes, edges, layers, clusters: [] };
}

/** The repository of flowres-words-many-dark-en.png, at the file level: two open folders side by side. */
export const shopGraph = () =>
  graphOf(
    [
      { id: "m:app/src/", parent: null, level: "module", open: true },
      { id: "f:app/src/main.ts", parent: "m:app/src/", level: "file", layer: 0 },
      { id: "f:app/src/total.ts", parent: "m:app/src/", level: "file", layer: 1 },
      { id: "f:app/src/format.ts", parent: "m:app/src/", level: "file", layer: 1 },
      { id: "f:app/src/guard.ts", parent: "m:app/src/", level: "file", layer: 2 },
      { id: "d:src/", parent: null, level: "folder", open: true },
      { id: "m:src/checkout/", parent: "d:src/", level: "module", open: true },
      { id: "f:src/checkout/limits.ts", parent: "m:src/checkout/", level: "file", layer: 2 },
      { id: "f:src/checkout/retry.ts", parent: "m:src/checkout/", level: "file", layer: 2 },
      { id: "f:src/checkout/payment.ts", parent: "m:src/checkout/", level: "file", layer: 3 },
      { id: "f:src/time.ts", parent: "d:src/", level: "file", layer: 2 },
    ],
    [
      ["f:app/src/main.ts", "f:app/src/total.ts"],
      ["f:app/src/main.ts", "f:app/src/format.ts"],
      ["f:src/checkout/retry.ts", "f:src/checkout/payment.ts"],
    ],
  );

/**
 * Four clusters, each with modules, a Tests and an Other files box, and a small one with the Other
 * files of the root and of `docs`: at `Clusters` with one of them open, at `Modules` and at `Files`.
 */
export function clusterLanesGraph(level: "cluster" | "module" | "file"): FlowGraph {
  const parts = { "apps/web": 6, "apps/api": 4, "packages/ui": 5, "packages/billing": 3 };
  const specs: Spec[] = [];
  const links: [string, string][] = [];
  const lane = (folder: string, cluster: string, tests: boolean) => {
    if (tests) specs.push({ id: `t:${folder}test/`, parent: cluster, level: "tests" });
    specs.push({ id: `o:${folder}`, parent: cluster, level: "other" });
  };
  Object.entries(parts).forEach(([name, count], at) => {
    const cluster = `c:${name}/`;
    const open = level !== "cluster" || at === 0;
    specs.push({ id: cluster, parent: null, level: "cluster", open, layer: at });
    if (!open) return;
    for (let m = 0; m < count; m++) {
      const id = `m:${name}/part${m}/`;
      specs.push({ id, parent: cluster, level: "module", open: level === "file", layer: at + m });
      if (m > 0 && level !== "file") links.push([`m:${name}/part${m - 1}/`, id]);
      for (let f = 0; level === "file" && f < 5; f++)
        specs.push({ id: `f:${name}/part${m}/f${f}.ts`, parent: id, level: "file", layer: at + f });
    }
    lane(`${name}/`, cluster, true);
  });
  const small = "c:~smaller/";
  specs.push({ id: small, parent: null, level: "cluster", open: level !== "cluster" });
  if (level !== "cluster") {
    specs.push(
      level === "file"
        ? { id: "f:scripts/run.ts", parent: small, level: "file" }
        : { id: "m:scripts/", parent: small, level: "module" },
    );
    for (const folder of ["", ".github/", "docs/"]) lane(folder, small, false);
  }
  return { ...graphOf(specs, links), level };
}

/** A repeatable stream of numbers from 0 to 1. */
function stream(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

/** A made-up repository at the file level: folders with modules, each open, files on five layers. */
export function madeUpGraph(seed: number): FlowGraph {
  const next = stream(seed);
  const specs: Spec[] = [];
  const files: { id: string; layer: number }[] = [];
  const file = (id: string, parent: string | null) => {
    const layer = Math.floor(next() * 5);
    specs.push({ id, parent, level: "file", layer });
    files.push({ id, layer });
  };
  const folders = 1 + Math.floor(next() * 4);
  for (let d = 0; d < folders; d++) {
    const dir = `d:p${d}/`;
    specs.push({ id: dir, parent: null, level: "folder", open: true });
    for (let m = 0; m < Math.floor(next() * 4); m++) {
      const mod = `m:p${d}/m${m}/`;
      specs.push({ id: mod, parent: dir, level: "module", open: true });
      for (let f = 0; f < 1 + Math.floor(next() * 5); f++) file(`f:p${d}/m${m}/f${f}.ts`, mod);
    }
    for (let f = 0; f < 1 + Math.floor(next() * 3); f++) file(`f:p${d}/f${f}.ts`, dir);
  }
  for (let f = 0; f < Math.floor(next() * 3); f++) file(`f:top${f}.ts`, null);
  const links = files.flatMap((from): [string, string][] => {
    const below = files.filter((to) => to.layer > from.layer);
    return below.length > 0 && next() < 0.7
      ? [[from.id, below[Math.floor(next() * below.length)]!.id]]
      : [];
  });
  return graphOf(specs, links);
}
