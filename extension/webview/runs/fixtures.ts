// Synthetic Runs for the Run tab tests: the three mockups of section 14.7 (`run-running-*.png`,
// `run-conflict-*.png`, `run-apply-*.png`) and the verified and stale states between them.
import type { Coded } from "../../src/shared/journal";
import type { RunState } from "../../src/shared/messages";
import type { Session } from "../../src/shared/journal";
import type { Step } from "../../src/shared/session";
import type { RunAgentView, RunView } from "./model";

export const STARTED = Date.UTC(2026, 11, 18, 5, 12, 0);
const minute = 60_000;

function coded(code: string, args: Record<string, string | number>, text: string): Coded {
  return { code, args, text };
}

function agent(letter: "a" | "b", change: Partial<RunAgentView> = {}): RunAgentView {
  const codex = letter === "a";
  return {
    id: `cr-0000000000000007-${letter}`,
    letter,
    tool: codex ? "codex" : "claude-code",
    model: codex ? "synthetic-codex-model" : "synthetic-claude-model",
    extra: null,
    worktree: `/synthetic/root/worktrees/cr-0000000000000007/${letter}`,
    branch: `lemon/run-7-${letter}`,
    state: "running",
    attempt: 1,
    attempts: 1,
    session: codex ? 41 : 42,
    result: null,
    verify: null,
    failure: null,
    ...change,
  };
}

function run(change: Partial<RunView> = {}): RunView {
  return {
    id: "cr-0000000000000007",
    number: 7,
    workspace: "ws-synthetic",
    title: "Fix CSV import dates",
    task: "CSV import breaks on 31.12.2025. Accept dd.mm.yyyy and yyyy-mm-dd.",
    base: {
      head: "9c41e2a0000000000000000000000000000000aa",
      commit: "5b0e7d1c00000000000000000000000000000000",
      dirty: false,
      digest: "d".repeat(64),
      branch: "main",
    },
    agents: [agent("a"), agent("b")],
    verify: "npm test",
    state: "running",
    stage: "work",
    block: null,
    hold: false,
    interrupted: false,
    merge: {
      state: "pending",
      commit: null,
      conflicts: [],
      files: 0,
      merged: [],
      error: null,
      changes: [],
    },
    verification: null,
    disposition: null,
    applied: null,
    successor: null,
    stale: false,
    stalePaths: [],
    notice: null,
    confirmedAt: null,
    createdAt: STARTED,
    updatedAt: STARTED + 12 * minute,
    seq: 120,
    lastEvent: 9,
    ...change,
  };
}

function session(id: number, tool: string, change: Partial<Session> = {}): Session {
  return {
    id,
    workspace: "ws-synthetic",
    actor: tool as Session["actor"],
    tool,
    agentSession: null,
    title: "Fix CSV import dates",
    model: null,
    tree: "",
    branch: null,
    state: "running",
    started: STARTED + 10_000,
    updated: STARTED + 12 * minute,
    ended: null,
    counts: { episodes: 1, prompts: 1, edits: 3, commands: 2, failures: 0 },
    verification: { state: "none", checks: [] } as unknown as Session["verification"],
    origin: "lemon" as Session["origin"],
    control: null,
    process: null,
    run: "cr-0000000000000007",
    usage: {
      input: 30_000,
      output: 6_100,
      cacheRead: 1_200,
      cacheWrite: 0,
      reasoning: 0,
      total: 37_300,
      costUsd: 0.42,
      billing: "api",
      reported: true,
      contextWindow: null,
      contextUsed: null,
      models: [],
    },
    plan: [
      { text: "Read the importer", status: "completed", source: "agent" },
      { text: "Parse both date formats", status: "completed", source: "agent" },
      { text: "Run the tests", status: "in_progress", source: "agent" },
      { text: "Hand the result over", status: "pending", source: "agent" },
    ],
    now: null,
    risk: 0,
    hooksMissing: false,
    episodes: [id * 10],
    host: "local",
    seq: 100 + id,
    ...change,
  };
}

function step(
  id: number,
  sessionId: number,
  kind: Step["kind"],
  text: string,
  provenance: Step["provenance"],
): Step {
  return {
    id,
    session: sessionId,
    episode: sessionId * 10,
    at: STARTED + id * minute,
    kind,
    text,
    textCode: null,
    provenance,
    source: "report_step",
    kindBy: "agent",
    status: null,
    items: [],
    events: [],
    supersedes: null,
    seq: 200 + id,
  };
}

/** The session of an agent: one that is done worked its plan through, as the real agents do. */
function sessionOf(view: RunView, id: number, tool: string): Session {
  const made = session(id, tool);
  if (view.agents.find((a) => a.session === id)?.state !== "done") return made;
  return { ...made, plan: made.plan.map((item) => ({ ...item, status: "completed" })) };
}

function state(view: RunView, events: RunState["events"] = []): RunState {
  return {
    now: STARTED + 30 * minute,
    host: "local",
    run: view,
    sessions: [sessionOf(view, 41, "codex"), sessionOf(view, 42, "claude-code")],
    steps: {
      41: [
        step(1, 41, "plan", "Parse both date formats in one place", "claim"),
        step(2, 41, "decision", "Unknown formats stop the import with the row number", "claim"),
        step(3, 41, "verify", "Running npm test", "fact"),
      ],
      42: [step(4, 42, "cause", "Months are 0-based in Date; the test caught it", "claim")],
    },
    events,
    // No prices: each card's estimate is `—` unless a test gives a table.
    prices: { date: "", models: {} },
  };
}

const retrying = coded(
  "run.attempt.retrying",
  { number: 1, command: "npm test", code: "1" },
  "Attempt 1 failed: npm test exit 1. LEMON retries up to 2 times, then stops and asks you.",
);

/** `run-running-*.png`: Codex runs its tests, Claude Code retries after a failed check. */
export function runningState(): RunState {
  const view = run({
    agents: [
      agent("a", { state: "verifying" }),
      agent("b", { state: "running", attempt: 2, attempts: 2, failure: retrying }),
    ],
  });
  const result = state(view);
  result.sessions[1] = session(42, "claude-code", {
    now: {
      activity: "edit",
      text: coded("now.editing", { path: "src/io/csv.ts" }, "editing src/io/csv.ts"),
      since: STARTED + 11 * minute,
      path: "src/io/csv.ts",
      command: null,
      approval: null,
      why: null,
      where: null,
    },
  });
  return result;
}

const doneResult = (files: [string, number, number][]) => ({
  commit: "c".repeat(40),
  files: files.length,
  added: files.reduce((n, f) => n + f[1], 0),
  removed: files.reduce((n, f) => n + f[2], 0),
  changes: files.map(([path, added, removed]) => ({
    path,
    status: "modified" as const,
    added,
    removed,
  })),
});

const doneAgents = () => [
  agent("a", {
    state: "done",
    result: doneResult([
      ["src/io/csv.ts", 9, 4],
      ["src/io/dates.ts", 31, 0],
      ["src/import.ts", 3, 1],
    ]),
    verify: {
      exitCode: 0,
      passed: 48,
      failed: 0,
      output: "",
      at: STARTED + 19 * minute,
      attempt: 1,
    },
  }),
  agent("b", {
    state: "done",
    attempt: 2,
    attempts: 2,
    result: doneResult([
      ["src/io/csv.ts", 6, 2],
      ["test/csv.test.ts", 22, 2],
    ]),
    verify: {
      exitCode: 0,
      passed: 49,
      failed: 0,
      output: "",
      at: STARTED + 21 * minute,
      attempt: 2,
    },
  }),
];

/** `run-conflict-*.png`: both agents done, one conflict in src/io/csv.ts. */
export function conflictState(): RunState {
  return state(
    run({
      state: "blocked",
      block: "mergeConflict",
      stage: "merge",
      agents: doneAgents(),
      merge: {
        state: "conflict",
        commit: null,
        files: 0,
        merged: ["a"],
        error: null,
        changes: [],
        conflicts: [
          {
            path: "src/io/csv.ts",
            lines: [40, 52],
            agents: ["a", "b"],
            choice: null,
            resolved: false,
            by: null,
            sides: [
              {
                agent: "a",
                lines: [
                  'const d = parseKnownFormats(text, ["yyyy-mm-dd", "dd.mm.yyyy"]);',
                  "if (!d) throw new CsvError(`Unknown date: ${text}`);",
                ],
              },
              {
                agent: "b",
                lines: [
                  "const m = /^(\\d{2})\\.(\\d{2})\\.(\\d{4})$/.exec(text);",
                  "if (m) return new Date(+m[3], +m[2] - 1, +m[1]);",
                ],
              },
            ],
          },
        ],
      },
    }),
  );
}

const verification = {
  passed: true,
  command: "npm test",
  exitCode: 0,
  output: "52 passing",
  at: STARTED + 28 * minute,
  testsPassed: 52,
  testsFailed: 0,
};

/** Merged and verified: Approve and apply is available. */
export function verifiedState(change: Partial<RunView> = {}): RunState {
  return state(
    run({
      state: "verified",
      stage: "approve",
      agents: doneAgents(),
      merge: {
        state: "merged",
        commit: "e".repeat(40),
        files: 4,
        merged: ["a", "b"],
        error: null,
        conflicts: [],
        changes: [
          { path: "src/import.ts", status: "modified", added: 3, removed: 1 },
          { path: "src/io/csv.ts", status: "modified", added: 9, removed: 10 },
          { path: "src/io/dates.ts", status: "added", added: 31, removed: 0 },
          { path: "test/csv.test.ts", status: "modified", added: 22, removed: 2 },
        ],
      },
      verification,
      ...change,
    }),
    [
      {
        at: STARTED + 26 * minute,
        text: coded(
          "run.event.chose",
          { path: "src/io/csv.ts", agent: "Codex" },
          "Conflict in src/io/csv.ts: you chose Codex's version.",
        ),
      },
      {
        at: STARTED + 28 * minute,
        text: coded(
          "run.event.verifyPassedCount",
          { command: "npm test", passed: 52, total: 52 },
          "npm test passed 52 of 52 on the merged tree.",
        ),
      },
    ],
  );
}

/** The person changed README.md after the start: approve is refused, Recheck is offered. */
export function staleState(): RunState {
  return verifiedState({ stale: true, stalePaths: ["README.md", "src/io/csv.ts"] });
}

export const APPLIED_AT = STARTED + 29 * minute + 6_000;

/** `run-apply-*.png`: applied once, then Approve pressed again. */
export function appliedState(): RunState {
  const verified = verifiedState();
  const view = verified.run;
  const applied = run({
    ...view,
    state: "approved",
    stage: "apply",
    disposition: "approved",
    applied: {
      files: ["src/import.ts", "src/io/csv.ts", "src/io/dates.ts", "test/csv.test.ts"],
      at: APPLIED_AT,
      change: "ext-approve-1",
      episode: 77,
    },
  });
  return state(applied, [
    ...verified.events,
    {
      at: APPLIED_AT - 1_000,
      text: coded("run.event.approved", {}, "Approved by you."),
    },
    {
      at: APPLIED_AT - 1_000,
      text: coded(
        "run.event.recheckSame",
        { branch: "main", head: "9c41e2a" },
        "Recheck: main is still at 9c41e2a, the Run's base.",
      ),
    },
    {
      at: APPLIED_AT,
      text: coded(
        "run.event.applied",
        { count: 4, branch: "main" },
        "Applied 4 files to main, once.",
      ),
    },
    {
      at: APPLIED_AT + 3_000,
      text: coded(
        "run.event.applyRepeated",
        {},
        "Approve pressed again: same result returned, nothing written.",
      ),
    },
  ]);
}
