// Wire types of driven sessions, approvals, questions, steps, usage and risk (docs/extension.md
// sections 6.4, 7, 8, 9, 10, 16, 17 and 22). Field names are those of the Rust structs of the host.
// Coordinator-owned: change only together with the contract.
import type { Coded, Episode, Session, Tool } from "./journal.ts";

export type ToolChoice = "allow" | "ask";
/** The tools a driven session may use without asking (section 7.4). */
export interface ToolsChoice {
  edit: ToolChoice;
  bash: ToolChoice;
  web: ToolChoice;
}

/** The driven process of a session (section 7.4). */
export interface Process {
  mode: "direct" | "isolated";
  cwd: string;
  state:
    | "starting"
    | "running"
    | "waiting"
    | "idle"
    | "pausing"
    | "paused"
    | "stopping"
    | "ended"
    | "failed"
    | "interrupted";
  turn: string | null;
  pid: number | null;
  paused: boolean;
  tools: ToolsChoice;
  model: string | null;
  /** The effort the person chose, which a resume keeps; null or absent for the agent's default. */
  effort?: string | null;
  started: number;
  ended: number | null;
  exit: number | null;
  error: Coded | null;
  /** A header notice that does not stop the session, such as `session.lemonToolsUnavailable` (sections 7.2, 7.3); null or absent when there is none. */
  notice?: Coded | null;
}

/** What a session is doing now: the DOING, WHY and WHERE lines (section 6.4). */
export interface Now {
  activity:
    | "approval"
    | "question"
    | "step"
    | "command"
    | "edit"
    | "read"
    | "writing"
    | "thinking"
    | "idle"
    | "ended"
    | "paused";
  /** Who states the DOING line (section 9.1): `claim` for the agent's own words, such as the first line of its final message. Absent from a host that predates it; the window then reads it from `activity`. */
  provenance?: Provenance;
  text: Coded;
  since: number;
  path: string | null;
  command: string | null;
  /**
   * The `command` events of the newest episode whose end nobody reported yet, whatever `text` says.
   * Absent from a host that predates it.
   */
  runs?: number[];
  approval: string | null;
  why: { text: Coded; provenance: Provenance; step: number | null } | null;
  /**
   * `tree`: the tree of the file when it is not the session's own, as an edit's detail names it.
   * `lines`: the first and the last line the newest edit changed, in the file as it is after it.
   * Absent for a read, for an edit whose text before it is not known, and from an older host.
   */
  where: { path: string; adds: string | null; tree?: string; lines?: [number, number] } | null;
}

export type Provenance = "claim" | "inference" | "fact";
export type StepKind =
  | "plan"
  | "hypothesis"
  | "cause"
  | "decision"
  | "verify"
  | "next"
  | "progress"
  | "fixed"
  | "blocked"
  | "done";
export type PlanStatus = "pending" | "in_progress" | "completed" | "blocked";

/** An interpretation step (section 9.1). */
export interface Step {
  id: number;
  session: number;
  episode: number;
  at: number;
  kind: StepKind;
  text: string;
  textCode: Coded | null;
  provenance: Provenance;
  source: string;
  kindBy: "agent" | "lemon";
  status: PlanStatus | null;
  items: PlanItem[];
  events: number[];
  supersedes: number | null;
  seq: number;
}

export interface PlanItem {
  text: string;
  status: PlanStatus;
  source: string;
}

export type ApprovalDecision = "allow" | "allowSession" | "allowAlways" | "deny" | "denyStop";

/** What a hook or the MCP server prints of a decision. */
export interface Decided {
  approval: string;
  decision: ApprovalDecision;
  /** The words for the agent, of a denial (docs/desktop.md sections 7.3 and 7.5). */
  message: string | null;
  /** The answers to `AskUserQuestion`: the question's text to a label or the person's words. */
  answers?: Record<string, string>;
}

/** A tool call waiting for, or decided by, the person (section 8.1). */
export interface Approval {
  id: string;
  session: number;
  episode: number | null;
  workspace: string;
  host: string;
  tool: Tool;
  kind: "command" | "edit" | "tool" | "permissions" | "network";
  toolName: string;
  title: Coded;
  detail: {
    command?: string;
    cwd?: string;
    files?: { path: string; added: number; removed: number }[];
    diff?: string;
    input?: unknown;
    reason?: { text: string; provenance: Provenance };
    actions?: unknown[];
    /**
     * The words of the rule `Always allow` makes of a command, as the host reads it: null when no
     * rule of words would answer this command the next time (section 8.4).
     */
    words?: string[] | null;
    /** The command writes a file through the shell: no rule for its program covers it. */
    writes?: true;
    /**
     * What the host read that the command does to the files of the repository (`Deletes src`), or
     * that it only reads. Empty when it read nothing of the kind, absent for a request that is no
     * command and from an older host (section 8.1): say it through `saidOf` of ./does.ts.
     */
    does?: Coded[];
  };
  risk: RiskSignal[];
  state: "pending" | "approved" | "denied" | "expired" | "cancelled";
  decision: ApprovalDecision | null;
  reason: string | null;
  rule: string | null;
  requested: number;
  decided: number | null;
  decidedBy: "person" | "rule" | null;
  seq: number;
}

export type RuleMatch =
  | { commandPrefix: string[] }
  | { pathGlob: string }
  | { readOnly: true }
  | { lemonNotes: true }
  | { any: true };

/** A LEMON rule that answers matching requests (section 8.4). */
export interface ApprovalRule {
  id: string;
  /** The project it counts in. `*`: in all projects (docs/inside.md section 6). */
  workspace: string;
  agent: "claude-code" | "codex" | "*";
  toolName: string;
  match: RuleMatch;
  session: number | null;
  risk: RiskSignal["kind"][];
  created: number;
  seq: number;
  /** How many requests it answered, and when it answered the last one. Absent from an older host. */
  used?: number;
  last?: number | null;
}

/** The rule part of `approval.decide` with `allowAlways` (section 8.7). */
export interface RuleRequest {
  match: ApprovalRule["match"];
  agent: ApprovalRule["agent"];
  session: number | null;
  risk: RiskSignal["kind"][];
  /**
   * `In all projects` (docs/inside.md section 6). Without it the rule counts in the project of the
   * request.
   */
  everywhere?: boolean;
}

/** An `ask_decision` question of an agent (section 10.3). */
export interface Question {
  id: string;
  session: number;
  episode: number | null;
  question: string;
  /** `about` is what the agent says of the choice; absent when it says nothing. */
  options: { label: string; value: string; about?: string }[];
  default: string | null;
  why: string | null;
  key: string | null;
  state: "pending" | "answered" | "dismissed" | "cancelled" | "expired";
  answer: string | null;
  option: number | null;
  decision: number | null;
  /** When it was asked (Unix ms, the host's clock); absent from a host of an older version. */
  asked?: number;
  seq: number;
}

/** Tokens and cost (section 17.1). */
export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /**
   * The parts of `cacheWrite` the agent said it keeps for 5 minutes and for an hour; absent from a
   * host of an older version.
   */
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  reasoning: number;
  total: number;
  costUsd: number | null;
  billing: "subscription" | "api" | "unknown";
  reported: boolean;
  contextWindow: number | null;
  contextUsed: number | null;
  models: {
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite5m?: number;
    cacheWrite1h?: number;
    reasoning: number;
    costUsd: number | null;
  }[];
}

/** A risk signal (section 16.1). */
export interface RiskSignal {
  id: string;
  kind: "outside-write" | "mass-delete" | "network" | "secret" | "force" | "dependencies";
  severity: "warn" | "danger";
  text: Coded;
  event: number | null;
  approval: string | null;
  path: string | null;
  command: string | null;
  at: number;
}

/**
 * The risks of one kind and severity in a session (section 16.3): how many, by the rows of the `RISK`
 * region, and the sentence of the newest one.
 */
export interface RiskCount {
  kind: RiskSignal["kind"];
  severity: RiskSignal["severity"];
  count: number;
  text: Coded;
}

/** How an MCP call is linked to its session (section 10.5). */
export interface McpLink {
  session?: number;
  /** The called conversation, from a server of the app (docs/desktop.md section 8.6). */
  conversation?: { agent: string; id: string };
  toolUseId?: string;
  ancestry: { pid: number; start: number }[];
  cwd: string;
  client: { name: string; version: string };
}

/** Params and results of the session, approval, question, MCP and usage methods (section 22.1). */
export interface SessionMethods {
  "session.start": {
    params: {
      workspace: string;
      tool: Tool;
      mode: "direct" | "isolated";
      prompt: string;
      cwd?: string;
      model?: string;
      effort?: string;
      tools?: ToolsChoice;
      change: string;
    };
    result: { session: number; episode: number; run: string | null };
  };
  "session.send": {
    params: { session: number; text: string; change: string };
    result: {
      session: number;
      episode: number;
      delivered: "steer" | "turn" | "continued" | "resumed" | "control";
    };
  };
  "session.pause": { params: { session: number; change: string }; result: Session };
  "session.interrupt": { params: { session: number; change: string }; result: Session };
  "session.stop": { params: { session: number; change: string }; result: Session };
  "session.resume": { params: { session: number; change: string }; result: Session };
  "session.continue": {
    params: { session: number; text?: string; change: string };
    result: Session;
  };
  "session.list": {
    params: { workspace?: string; host?: string };
    result: { sessions: Session[] };
  };
  "session.show": {
    params: { session: number };
    result: { session: Session; episodes: Episode[] };
  };
  /** The Tools choice of a driven session (section 7.4): stored as `process.tools`, with the session rules made to agree. */
  "session.tools": {
    params: { session: number; tools: ToolsChoice; change: string };
    result: Session;
  };
  "approval.request": {
    params:
      | {
          session?: number;
          link: McpLink;
          tool: "claude-code" | "codex";
          request: { toolName: string; input: unknown; toolUseId?: string };
        }
      /** A permission hook with what the agent gave it (docs/desktop.md section 7.2). */
      | {
          agent: Tool;
          conversation: string;
          payload: unknown;
          process: { pid: number; start: number } | null;
          /** When the hook began. Absent from a hook of an older LEMON. */
          at?: number;
        };
    /** `leave`: the hook ends without an answer, and the agent asks by itself. */
    result:
      | {
          /** Null when it was a tool or a command of LEMON itself: nothing is kept of it (7.9). */
          approval: Approval | null;
          decided: null | Omit<Decided, "approval">;
        }
      | { leave: true };
  };
  "approval.wait": {
    params: { ids: string[]; timeoutMs: number };
    /** `leave` names the requests whose hook ends without an answer. */
    result: { decided: Decided[]; leave: string[] };
  };
  "approval.decide": {
    params: {
      approval: string;
      /** `terminal`: the hook ends without an answer and the agent asks there (7.6, 7.7). */
      decision: ApprovalDecision | "terminal";
      reason?: string;
      rule?: RuleRequest;
      /** All questions of the request, the text of each to its label, its labels or own words (7.4). */
      answers?: Record<string, string | string[]>;
      /** With `allow` alone: one of the permission modes Claude Code suggested with the request (7.3). */
      mode?: string;
      change: string;
    };
    result: Approval;
  };
  "approval.list": {
    params: { workspace?: string; state?: Approval["state"] };
    result: { approvals: Approval[] };
  };
  "approval.rules": { params: { workspace: string }; result: { rules: ApprovalRule[] } };
  "approval.saveRule": {
    params: {
      rule: Omit<ApprovalRule, "id" | "created" | "seq"> & { id?: string };
      change: string;
    };
    result: ApprovalRule;
  };
  "approval.removeRule": { params: { rule: string; change: string }; result: { removed: true } };
  "approval.configure": {
    params: { alwaysAsk: boolean; change: string };
    result: { alwaysAsk: boolean };
  };
  "question.answer": {
    params: {
      question: string;
      answer?: string;
      option?: number;
      /** The answers to all questions of one request, by the text of the question. */
      answers?: Record<string, string>;
      dismiss?: boolean;
      change: string;
    };
    result: Question;
  };
  "question.list": {
    params: { workspace?: string; state?: Question["state"] };
    result: { questions: Question[] };
  };
  "question.wait": {
    params: { ids: string[]; timeoutMs: number };
    /** `leave` names the questions nobody can answer any more: the window was closed. */
    result: { answered: Question[]; leave: string[] };
  };
  "mcp.call": {
    params: {
      tool: string;
      arguments: Record<string, unknown>;
      client: { name: string; version: string };
      link: McpLink;
      /** The ID of this call: sent again, it is done once. */
      change?: string;
    };
    result: Record<string, unknown> | { error: Coded };
  };
  "usage.show": {
    params: {
      workspace: string;
      session?: number;
      episode?: number;
      since?: number;
      /** Tokens up to this time, for the status bar of an earlier time (docs/desktop.md 12.11). */
      until?: number;
    };
    result: { usage: Usage; bySession: { session: number; usage: Usage }[] };
  };
}

export type SessionMethod = keyof SessionMethods;

/** How a check ended, as far as anybody told it (section 3.3). */
export type CheckResult = "passed" | "failed" | "untold";

/**
 * How the command of a `command` event's detail, or a check of a session's verification, ended:
 * the same rule as `check_result_of` of the host (host/src/journal/checks.rs), which every reader
 * asks. What the event says of its check comes first. Else a result told as failed is failed, an exit
 * code of 0 is a pass, and neither is untold: no pass and no failure.
 */
export function checkResult(detail: {
  exitCode: number | null;
  failed: boolean;
  result?: CheckResult;
}): CheckResult {
  if (detail.result) return detail.result;
  if (detail.failed) return "failed";
  if (detail.exitCode === null) return "untold";
  return detail.exitCode === 0 ? "passed" : "failed";
}
