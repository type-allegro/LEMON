// Synthetic journal data for unit tests, in the shapes of docs/extension.md section 22.2. Not part
// of the extension build (see tsconfig.build.json).
import type { BlameRange, Decision, Episode, JournalEvent, Session } from "../src/shared/journal";

export const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

export function session(over: Partial<Session> = {}): Session {
  return {
    id: 1,
    workspace: "w1",
    actor: "claude-code",
    tool: "claude-code",
    agentSession: "s1",
    title: "Fix flaky checkout test",
    model: "model-x",
    tree: "",
    branch: "main",
    state: "running",
    started: NOW - 252_000,
    updated: NOW - 5_000,
    ended: null,
    counts: { episodes: 1, prompts: 1, edits: 3, commands: 2, failures: 1 },
    verification: { state: "passed", checks: [] },
    origin: "hook",
    control: "observed",
    process: null,
    run: null,
    usage: null,
    plan: [],
    now: null,
    risk: 0,
    hooksMissing: false,
    episodes: [1],
    number: 1,
    host: "local",
    seq: 10,
    ...over,
  };
}

export function episode(over: Partial<Episode> = {}): Episode {
  return {
    id: 1,
    number: 1,
    workspace: "w1",
    session: 1,
    actor: "claude-code",
    title: "Fix flaky checkout test",
    instruction: null,
    via: "agent-ui",
    state: "running",
    started: NOW - 252_000,
    ended: null,
    counts: { edits: 3, commands: 2, failures: 1 },
    verification: { state: "passed", checks: [] },
    seq: 10,
    ...over,
  };
}

export function decision(over: Partial<Decision> = {}): Decision {
  return {
    id: 1,
    number: 1,
    workspace: "w1",
    key: "retry limit",
    value: "3",
    status: "assumption",
    actor: "claude-code",
    session: 1,
    episode: 1,
    event: null,
    rationale: null,
    paths: [],
    supersedes: null,
    replacedBy: null,
    created: NOW - 2 * 60_000,
    confirmed: null,
    seq: 5,
    ...over,
  };
}

/** An event; its `id` is its `seq` unless given (section 22.2). */
export function event(over: Partial<JournalEvent> & { seq: number }): JournalEvent {
  return {
    id: over.seq,
    workspace: "w1",
    session: 1,
    episode: 1,
    at: NOW,
    actor: "claude-code",
    kind: "prompt",
    summary: "",
    summaryCode: null,
    files: [],
    detail: { kind: "prompt", text: "", via: "agent-ui" },
    call: null,
    confidence: null,
    step: null,
    ...over,
  };
}

/** A blame range of an event of episode 1 in session 1 (sections 13.8 and 18). */
export function blameRange(over: Partial<BlameRange> = {}): BlameRange {
  return {
    start: 12,
    end: 24,
    event: 7,
    session: 1,
    episode: 1,
    actor: "claude-code",
    at: NOW - 2 * 60_000,
    exact: true,
    confidence: null,
    unattributed: false,
    ...over,
  };
}
