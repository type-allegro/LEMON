// Synthetic expense CLI data shared by webview tests and the VS Code visual checks.
import type { FlowGraph, FlowNode } from "../../src/shared/flow";
import type {
  Coded,
  EventDetail,
  JournalEvent,
  Session,
  ShownEdit,
} from "../../src/shared/journal";
import type { SessionRow, SessionWindowState } from "../../src/shared/messages";
import type {
  Approval,
  ApprovalRule,
  Now,
  RiskSignal,
  Step,
  StepKind,
} from "../../src/shared/session";
import { runRows } from "../../src/window/journal";

const now = Date.UTC(2026, 11, 18, 14, 8, 12);
const started = now - 372_000;
const workspace = { id: "expense-cli", root: "/expense-cli", name: "expense-cli", seq: 50 };
const coded = (code: string, text: string, args: Coded["args"] = {}): Coded => ({
  code,
  args,
  text,
});
const instruction = "Warn me when a category goes over its monthly limit";

export const sessionFixture: Session = {
  id: 1,
  workspace: workspace.id,
  actor: "claude-code",
  tool: "claude-code",
  agentSession: "fixture",
  title: "Add monthly budget limits",
  model: "claude-sonnet-5",
  tree: "",
  branch: "main",
  state: "running",
  started,
  updated: now,
  ended: null,
  counts: { prompts: 1, episodes: 1, commands: 2, edits: 3, failures: 1 },
  verification: { state: "passed", checks: [] },
  origin: "driven",
  control: "driven",
  // The host gives every session LEMON drives its process (section 7.4). Claude Code's runs on
  // while a request waits; only Codex says `waiting`.
  process: {
    mode: "direct",
    cwd: workspace.root,
    state: "running",
    turn: "turn-1",
    pid: 4242,
    paused: false,
    tools: { edit: "allow", bash: "ask", web: "ask" },
    model: "claude-sonnet-5",
    started,
    ended: null,
    exit: null,
    error: null,
  },
  run: null,
  usage: {
    input: 48_200,
    output: 9_600,
    cacheRead: 1_210_000,
    cacheWrite: 61_000,
    cacheWrite5m: 61_000,
    cacheWrite1h: 0,
    reasoning: 0,
    total: 1_328_800,
    costUsd: 3.84,
    billing: "subscription",
    reported: true,
    contextWindow: 1_000_000,
    contextUsed: 116_000,
    models: [
      {
        model: "claude-sonnet-5",
        input: 48_200,
        output: 9_600,
        cacheRead: 1_210_000,
        cacheWrite: 61_000,
        cacheWrite5m: 61_000,
        cacheWrite1h: 0,
        reasoning: 0,
        costUsd: null,
      },
    ],
  },
  plan: [
    { text: "Read how expenses are stored", status: "completed", source: "todo" },
    { text: "Add a limits module", status: "completed", source: "todo" },
    { text: "Check the limit when adding an expense", status: "in_progress", source: "todo" },
    { text: "Add the expense budget command", status: "pending", source: "todo" },
    { text: "Run all tests", status: "pending", source: "todo" },
  ],
  now: {
    activity: "step",
    provenance: "claim",
    since: now - 30_000,
    path: "src/commands/add.ts",
    command: null,
    runs: [],
    approval: null,
    text: coded("now.step", "Step 3 of 5: check the monthly limit when an expense is added", {
      step: 3,
      total: 5,
      text: "check the monthly limit when an expense is added",
    }),
    why: {
      text: coded("now.prompt", instruction, { text: instruction }),
      provenance: "fact",
      step: null,
    },
    where: { path: "src/commands/add.ts", adds: "src/budget/limits.ts", lines: [28, 32] },
  },
  risk: 3,
  // Those of `network`, `secret` and `dependencies` below, as the host counts them.
  risks: [
    {
      kind: "network",
      severity: "warn",
      count: 1,
      text: coded("risk.network.command", "Network command: npm install date-fns@4", {
        command: "npm install date-fns@4",
      }),
    },
    {
      kind: "secret",
      severity: "warn",
      count: 1,
      text: coded("risk.secret.read", "Reads .env", { file: ".env" }),
    },
    {
      kind: "dependencies",
      severity: "warn",
      count: 1,
      text: coded("risk.dependencies.two", "Changes package.json and package-lock.json", {
        file: "package.json",
        other: "package-lock.json",
      }),
    },
  ],
  hooksMissing: false,
  hooked: true,
  episodes: [14],
  number: 14,
  host: "local",
  seq: 11,
};

const network: RiskSignal = {
  id: "network",
  kind: "network",
  severity: "warn",
  text: coded("risk.network.command", "Network command: npm install date-fns@4", {
    command: "npm install date-fns@4",
  }),
  event: null,
  approval: "fixture",
  path: null,
  command: "npm install date-fns@4",
  at: now - 42_000,
};

/**
 * What the request changes, as the host finds it before `npm install date-fns@4` runs (section
 * 16.1, host/src/risk/rules.rs): the manifest and the lock file npm writes.
 */
const dependencies: RiskSignal = {
  id: "package",
  kind: "dependencies",
  severity: "warn",
  text: coded("risk.dependencies.two", "Changes package.json and package-lock.json", {
    file: "package.json",
    other: "package-lock.json",
  }),
  event: null,
  approval: "fixture",
  path: null,
  command: "npm install date-fns@4",
  at: now - 42_000,
};

/** The read of .env under the hypothesis step (event 2), 52 s into the episode. */
const secret: RiskSignal = {
  id: "env",
  kind: "secret",
  severity: "warn",
  text: coded("risk.secret.read", "Reads .env", { file: ".env" }),
  event: 2,
  approval: null,
  path: ".env",
  command: null,
  at: started + 52_000,
};

const approval: Approval = {
  id: "fixture",
  session: 1,
  episode: 14,
  workspace: workspace.id,
  host: "local",
  tool: "claude-code",
  kind: "command",
  toolName: "Bash",
  title: coded("approval.title.run", "Run npm install date-fns@4", {
    command: "npm install date-fns@4",
  }),
  detail: {
    command: "npm install date-fns@4",
    cwd: workspace.root,
    words: ["npm", "install", "date-fns@4"],
    reason: {
      text: "Month boundaries in local time are simpler with date-fns.",
      provenance: "claim",
    },
    does: [],
  },
  risk: [network, dependencies],
  state: "pending",
  decision: null,
  reason: null,
  rule: null,
  requested: now - 42_000,
  decided: null,
  decidedBy: null,
  seq: 11,
};

/** An event of the session; `more` is what the host adds to it: its files, the tool's call. */
function event(
  id: number,
  seconds: number,
  detail: EventDetail,
  summary: string | Coded,
  step: number | null = null,
  more: Partial<JournalEvent> = {},
): JournalEvent {
  return {
    id,
    seq: id,
    session: 1,
    episode: 14,
    workspace: workspace.id,
    at: started + seconds * 1000,
    actor: "claude-code",
    detail,
    summary: typeof summary === "string" ? summary : summary.text,
    summaryCode: typeof summary === "string" ? null : summary,
    files: [],
    kind: detail.kind,
    step,
    confidence: null,
    call: null,
    ...more,
  };
}

/**
 * The newest edit as the host sends it with the session (section 6.4): its event has a version and
 * no patch, and the diff is computed from the versions when the session is read.
 */
const editing: ShownEdit = {
  event: 5,
  episode: 14,
  at: started + 362_000,
  path: "src/commands/add.ts",
  tree: "",
  added: 5,
  removed: 1,
  version: 1,
  diff: [
    "@@ -27,3 +27,7 @@",
    "   const entry = await ledger.add({ amount, category, note });",
    "-  print(`Added ${cents(entry.amount)}.`);",
    "+  print(`Added ${cents(entry.amount)} to ${category}.`);",
    "+  const status = checkLimit(entry, await loadLimits());",
    "+  if (status.over) warn(overMessage(category, status));",
    "+  else if (status.near) print(nearMessage(category, status));",
    "+  await saveStatus(category, status);",
    " }",
    "",
  ].join("\n"),
  more: 0,
  deleted: false,
  revertable: true,
};

const READ = ["src/ledger.ts", "src/money.ts", "src/commands/add.ts", "bin/cli.ts", ".env"];

const events = [
  event(1, 0, { kind: "prompt", text: instruction, via: "agent-ui" }, instruction),
  event(2, 41, { kind: "read", paths: READ }, "Read 5 files", 2, {
    files: READ,
    call: "toolu_read",
  }),
  event(
    3,
    72,
    { kind: "decision", action: "created", decision: 1 },
    "Limits reset on the 1st of each month",
    3,
  ),
  event(
    4,
    190,
    {
      kind: "command",
      command: "npm test",
      exitCode: 1,
      failed: true,
      check: true,
      output: "2 of 43 tests failed.",
      durationMs: null,
      declined: false,
    },
    coded("summary.command.ran", "Ran npm test (exit 1)", {
      command: "npm test",
      exit: 1,
      count: 2,
    }),
    3,
    { call: "toolu_test" },
  ),
  event(
    editing.event,
    362,
    { kind: "edit", path: editing.path, added: 5, removed: 1, version: editing.version },
    "Edited src/commands/add.ts (+5 -1)",
    6,
    {
      files: [editing.path],
      call: "toolu_edit",
      confidence: {
        level: "exact",
        percent: null,
        reason: coded("confidence.exact.hook", "Reported by the tool"),
      },
    },
  ),
];

/**
 * A step the agent reported (its own words), or with `by` one LEMON took from events: those carry a
 * coded sentence and the events they rest on, and a reported step carries neither.
 */
function step(
  id: number,
  seconds: number,
  kind: StepKind,
  said: string | Coded,
  by: Pick<Step, "provenance" | "source" | "events"> = {
    provenance: "claim",
    source: "report_step",
    events: [],
  },
): Step {
  return {
    id,
    session: 1,
    episode: 14,
    at: started + seconds * 1000,
    kind,
    text: typeof said === "string" ? said : said.text,
    textCode: typeof said === "string" ? null : said,
    kindBy: typeof said === "string" ? "agent" : "lemon",
    status: null,
    items: [],
    supersedes: null,
    seq: id,
    ...by,
  };
}

const steps = [
  {
    ...step(
      1,
      8,
      "plan",
      "Read storage, add a limits module, check on add, add a budget command, run tests.",
    ),
    items: sessionFixture.plan,
  },
  step(2, 41, "hypothesis", "Amounts are stored as integer cents, so limits should be cents too."),
  step(3, 72, "decision", "Limits reset on the 1st of each month, local time."),
  step(
    4,
    190,
    "verify",
    coded("steps.fact.failed", "npm test failed (exit 1)", { check: "npm test", exit: 1 }),
    { provenance: "fact", source: "event", events: [4] },
  ),
  step(5, 212, "cause", "The month key used UTC, so 23:30 on the 31st counted as next month."),
  step(
    6,
    260,
    "fixed",
    coded("steps.fixed", "Fixed: npm test passes after editing 1 file (src/budget/limits.ts)", {
      check: "npm test",
      count: 1,
      paths: "src/budget/limits.ts",
      slot: "check:4",
    }),
    { provenance: "inference", source: "rule:fixed", events: [4] },
  ),
  step(7, 362, "next", "Install date-fns, add the expense budget command, run all tests."),
];

function node(id: string, path: string, name = id, shape: Partial<FlowNode> = {}): FlowNode {
  return {
    id,
    path,
    name,
    level: "module",
    language: "ts",
    entry: null,
    face: null,
    files: 4,
    modules: 1,
    lines: 4,
    unresolved: 0,
    parent: null,
    openable: true,
    open: false,
    tests: null,
    ...shape,
  };
}

// The shape a host sends for expense-cli (session-live-*.png): the entry bin/cli.ts as a file node,
// the tests as the tests lane, five modules, 31 files in all.
const graph: FlowGraph = {
  revision: 1,
  level: "module",
  nodes: [
    node("cli", "bin/cli.ts", "bin/cli", {
      level: "file",
      entry: "package.json bin",
      files: 1,
      modules: 0,
      openable: false,
    }),
    node("commands", "src/commands", "commands", { files: 6 }),
    node("budget", "src/budget", "budget", { files: 5 }),
    node("report", "src/report"),
    node("test", "test", "test", {
      level: "tests",
      files: 6,
      modules: 0,
      openable: false,
      tests: [{ path: "test/budget.test.ts", result: "passed" }],
    }),
    node("core", "src/core", "core", { files: 5 }),
    node("io", "src/io"),
  ],
  edges: [
    ["cli", "commands"],
    ["commands", "budget"],
    ["commands", "report"],
    ["commands", "io"],
    ["budget", "core"],
    ["report", "core"],
    ["core", "io"],
  ].map(([from, to]) => ({
    from: from!,
    to: to!,
    kinds: ["import"],
    count: 1,
    typeOnly: false,
    cfg: false,
  })),
  entries: ["bin/cli.ts"],
  layers: { cli: 0, commands: 1, budget: 2, report: 2, test: 2, core: 3, io: 3 },
  clusters: [],
  excluded: { files: 0, patterns: [] },
  indexing: null,
  read: now - 90_000,
};

const miniMap: NonNullable<SessionWindowState["miniMap"]> = {
  graph,
  overlays: {
    editing: [{ node: "commands", tool: "claude-code", at: now }],
    reading: [{ node: "budget", tool: "claude-code", at: now }],
    path: { tool: "claude-code", session: 1, episode: 14, nodes: ["cli", "commands", "budget"] },
    checks: [],
    decisions: [],
    changed: [],
    runs: [],
    desktop: [],
    approvals: [],
  },
};

const MINUTE = 60_000;

const ENDED: Partial<Now> = {
  activity: "ended",
  provenance: "fact",
  text: coded("now.ended", "Ended"),
};

function other(
  id: number,
  title: string,
  tool: string,
  state: Session["state"],
  {
    activity,
    age,
    ended = null,
    verification = { state: "none", checks: [] },
    billing = "subscription",
  }: {
    /** What it does now; a session that ended says so. */
    activity?: Partial<Now>;
    /** Minutes since the session started. */
    age: number;
    /** Minutes since the session ended. */
    ended?: number | null;
    verification?: Session["verification"];
    billing?: "subscription" | "api";
  },
): Session {
  const actor = tool === "cursor" || tool === "codex" ? tool : "claude-code";
  const end = ended === null ? null : now - ended * MINUTE;
  return {
    ...sessionFixture,
    process: {
      ...sessionFixture.process!,
      started: (end ?? now) - age * MINUTE,
      ...(end === null
        ? { state: state === "paused" || state === "idle" ? state : "running" }
        : { state: "ended", pid: null, ended: end, exit: 0 }),
    },
    id,
    title,
    actor,
    tool,
    state,
    now: { ...sessionFixture.now!, ...(end === null ? activity : { ...ENDED, since: end }) },
    started: (end ?? now) - age * MINUTE,
    updated: end ?? now - id * 1000,
    ended: end,
    verification,
    risk: 0,
    risks: [],
    usage: { ...sessionFixture.usage!, billing },
  };
}

/** A command that has run for `ms`. */
const running = (command: string, ms: number): Partial<Now> => ({
  activity: "command",
  provenance: "fact",
  command,
  since: now - ms,
  text: coded("now.command", `Running ${command}`, { command }),
});

const check = (failed: boolean, at: number, event: number) => ({
  command: "npm test",
  exitCode: failed ? 1 : 0,
  failed,
  at,
  event,
});

const rules: ApprovalRule[] = [
  { match: { commandPrefix: ["npm", "test"] }, agent: "claude-code", toolName: "Bash" },
  { match: { commandPrefix: ["git", "status"] }, agent: "*", toolName: "Bash" },
  { match: { pathGlob: "src/**" }, agent: "codex", toolName: "Edit" },
].map((rule, index) => ({
  id: `rule-${index + 1}`,
  workspace: workspace.id,
  session: null,
  risk: [],
  created: now - (3 - index) * MINUTE,
  seq: 20 + index,
  ...(rule as Pick<ApprovalRule, "match" | "agent" | "toolName">),
}));

/** The Run of two sessions of the list, by its ID as the host names it. */
export const RUN = "cr-7b1d0c52e94f3a68";
const runs = new Map([[RUN, { number: 7, title: "CSV import dates" }]]);

export function windowFixture(view: "live" | "first" | "empty" = "live"): SessionWindowState {
  const live = view === "live";
  const local = {
    id: "local",
    label: "This computer" as const,
    fingerprint: null,
    state: "connected" as const,
    rttMs: null,
    lostAt: null,
    retryInMs: null,
    attempt: null,
    events: { received: 0, waiting: false, last: null },
    clockOffsetMs: null,
  };
  const sessions: SessionRow[] = live
    ? [
        { host: "local", session: sessionFixture, pending: 1, group: "running" },
        {
          host: "local",
          session: {
            ...other(2, "CSV import dates", "codex", "running", {
              age: 3,
              activity: running("npm test", 4_000),
            }),
            run: RUN,
          },
          pending: 0,
          group: "running",
        },
        {
          host: "local",
          session: other(3, "Shorter README examples", "cursor", "running", {
            age: 12,
            activity: {
              activity: "edit",
              provenance: "fact",
              path: "README.md",
              text: coded("now.edit", "Editing README.md", { path: "README.md" }),
            },
          }),
          pending: 0,
          group: "running",
        },
        {
          host: "local",
          session: other(4, "Speed up report for 5 years", "codex", "running", {
            age: 18,
            billing: "api",
            activity: running("npm run bench", 9_000),
          }),
          pending: 0,
          group: "running",
        },
        {
          host: "local",
          session: {
            ...other(8, "CSV import dates", "claude-code", "idle", {
              age: 3,
              activity: {
                activity: "idle",
                provenance: "claim",
                text: coded("now.done", "Done: The dates are read in local time.", {
                  text: "The dates are read in local time.",
                }),
              },
              verification: { state: "failed", checks: [check(true, now - 40_000, 93)] },
            }),
            run: RUN,
          },
          pending: 0,
          group: "running",
        },
        {
          host: "local",
          session: other(5, "Add --json to list", "codex", "ended", {
            age: 9,
            ended: 120,
            billing: "api",
            verification: { state: "passed", checks: [check(false, now - 121 * MINUTE, 90)] },
          }),
          pending: 0,
          group: "recent",
        },
        {
          host: "local",
          session: other(6, "Category totals report", "claude-code", "ended", {
            age: 14,
            ended: 26 * 60,
            verification: {
              state: "failed",
              checks: [
                check(true, now - 26 * 60 * MINUTE, 91),
                { ...check(true, now - 26 * 60 * MINUTE, 92), command: "npm run lint" },
              ],
            },
          }),
          pending: 0,
          group: "recent",
        },
        {
          host: "local",
          session: other(7, "Rename money helpers", "cursor", "ended", {
            age: 6,
            ended: 4 * 24 * 60,
          }),
          pending: 0,
          group: "recent",
        },
      ]
    : [];
  return {
    now,
    hosts: [local],
    workspaces: [{ host: "local", workspace }],
    sessions,
    ...(live ? { runs: runRows(sessions, runs), runNumbers: { [RUN]: 7 } } : {}),
    start: {
      firstRun: view === "first",
      workspace: workspace.name,
      tools: [
        {
          tool: "claude-code",
          version: "claude 2.1.349",
          signedIn: true,
          connected: view === "empty",
        },
        { tool: "codex", version: "codex 0.177.4", signedIn: true, connected: view === "empty" },
        { tool: "cursor", version: null, signedIn: null, connected: false },
      ],
      mapSummary: { entry: "bin/cli.ts", modules: 5, files: 31, updated: now },
    },
    selected: live
      ? {
          host: "local",
          session: sessionFixture,
          episodes: [
            {
              id: 14,
              number: 14,
              session: 1,
              actor: "claude-code",
              workspace: workspace.id,
              title: instruction,
              instruction: 1,
              via: "agent-ui",
              state: "running",
              started,
              ended: null,
              counts: { edits: 3, commands: 2, failures: 1 },
              verification: { state: "passed", checks: [] },
              seq: 5,
            },
          ],
          events,
          steps,
          approvals: [approval],
          questions: [],
          decisions: [
            {
              id: 1,
              number: 1,
              workspace: workspace.id,
              key: "Monthly reset",
              value: "Local time",
              status: "assumption",
              actor: "claude-code",
              session: 1,
              episode: 14,
              event: 3,
              rationale: null,
              paths: [],
              supersedes: null,
              replacedBy: null,
              created: now,
              confirmed: null,
              seq: 3,
            },
          ],
          usage: sessionFixture.usage,
          today: { host: "local", costUsd: 12.05 },
          risk: [network, dependencies, secret],
          editingNow: { ...editing, now: true, live: true, lines: [27, 33] },
          changes: [
            { path: "src/budget/limits.ts", tree: "", status: "added", added: 52, removed: 0 },
            { path: "src/commands/add.ts", tree: "", status: "modified", added: 5, removed: 1 },
            { path: "test/budget.test.ts", tree: "", status: "modified", added: 4, removed: 4 },
          ],
          uncertain: null,
          hasEarlier: false,
          follow: true,
        }
      : null,
    miniMap: live
      ? miniMap
      : { graph, overlays: { ...miniMap.overlays, editing: [], reading: [], path: null } },
    mapPage: null,
    rules: view === "empty" ? rules : [],
    composer: {
      mode: live ? "message" : "newTask",
      tools: ["claude-code", "codex"],
      models: { "claude-code": ["claude-sonnet-5"], codex: ["gpt-5.5-codex"] },
      toolsChoice: { edit: "allow", bash: "ask", web: "ask" },
    },
    // Synthetic prices, USD per million tokens, so the estimate reads as in session-live-*.png.
    prices: {
      date: "2026-12-01",
      models: { "claude-sonnet-5": { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 9.55 } },
    },
    banners: [],
  };
}

/** `state` with the answer `yes` for each folder it lists: a Run can start there (section 7.5). */
export const foldersReady = (state: SessionWindowState): SessionWindowState => ({
  ...state,
  runReady: state.workspaces.map(({ host, workspace }) => ({
    host,
    workspace: workspace.id,
    answer: "yes",
  })),
});
