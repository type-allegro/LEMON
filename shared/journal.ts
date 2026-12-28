// Wire types of the journal (docs/extension.md sections 3, 4, 5, 11, 21 and 22). Field names are
// those of the Rust structs in host/src/journal. Coordinator-owned: change only together with the
// contract.
import type { RevertTarget } from "./changes.ts";
import type { CodeRun } from "./coderun.ts";
import type {
  Approval,
  ApprovalDecision,
  Now,
  PlanItem,
  Process,
  Question,
  RiskCount,
  RiskSignal,
  Step,
  Usage,
} from "./session.ts";

export type Actor = "claude-code" | "codex" | "cursor" | "person" | "git" | "other";
export type Tool = "claude-code" | "codex" | "cursor";
export type Control = "driven" | "attached" | "observed";

/**
 * A host sentence the UI shows: a stable code, its arguments, and the English text (section 6.13).
 * An argument may be a coded sentence itself: it is translated before it fills the outer one.
 */
export interface Coded {
  code: string;
  args: Record<string, string | number | Coded>;
  text: string;
}

/** What LEMON could not read of a session (section 11.1). */
export interface Unread {
  /** Transcript lines above 32 MiB, which were passed over. */
  long?: number;
  /** Transcript lines that hold something of the conversation this host does not know. */
  unknown?: number;
  /** Why the connection to an attached session was lost. */
  link?: Coded;
}

/** Attribution confidence of an edit (section 18). */
export interface Confidence {
  level: "exact" | "likely" | "command" | "unattributed";
  percent: number | null;
  reason: Coded;
}

export type VerificationState = "none" | "passed" | "failed" | "stale";
export type DecisionStatus = "assumption" | "confirmed" | "decided" | "replaced" | "retired";

/**
 * The edit the session window shows (section 6.4): the newest edit of the file `now.where` names,
 * else the newest one of the session. The host computes its diff when the session is read; the event
 * in the journal holds none.
 */
export interface ShownEdit {
  event: number;
  episode: number | null;
  at: number;
  path: string;
  /** The tree of the file, the session's own or another worktree. */
  tree: string;
  added: number;
  removed: number;
  /** Null for an imported edit, whose diff is the patch of its event. */
  version: number | null;
  /**
   * A unified diff with one line around each change, up to 64 KiB; the patch of an imported edit
   * may name no place. Null when no text of the file is stored (binary, above 2 MiB).
   */
  diff: string | null;
  /** The lines of the diff that are left out. */
  more: number;
  /** The edit took the file away. */
  deleted: boolean;
  /** `true`, or the sentence that says why this edit cannot be reverted (section 13.6). */
  revertable: true | Coded;
}

export interface Workspace {
  id: string;
  root: string;
  name: string;
  seq: number;
}

export interface Check {
  command: string;
  exitCode: number | null;
  failed: boolean;
  at: number;
  event: number;
}

export interface Verification {
  state: VerificationState;
  checks: Check[];
}

export type SessionState = "running" | "idle" | "paused" | "ended";
export type SessionOrigin =
  "hook" | "driven" | "transcript" | "import" | "ingest" | "person" | "migrated";
/** How an instruction reached the agent (section 3.1). */
export type PromptVia = "agent-ui" | "lemon" | "steer" | "resume";

/** One agent conversation (section 3.1). */
export interface Session {
  id: number;
  /**
   * The number of its newest episode, which people read as `#14`; null before the first one, absent
   * from an older host. The ID is never shown as `#<id>`.
   */
  number?: number | null;
  workspace: string;
  actor: Actor;
  tool: string;
  agentSession: string | null;
  title: string;
  model: string | null;
  tree: string;
  branch: string | null;
  state: SessionState;
  started: number;
  updated: number;
  ended: number | null;
  counts: { episodes: number; prompts: number; edits: number; commands: number; failures: number };
  verification: Verification;
  origin: SessionOrigin;
  control: Control | null;
  process: Process | null;
  run: string | null;
  usage: Usage | null;
  plan: PlanItem[];
  now: Now | null;
  risk: number;
  /**
   * What the row and the header count (section 16.3), those of the requests that wait included. Null
   * while the host still looks at events of the session; absent from an older host.
   */
  risks?: RiskCount[] | null;
  hooksMissing: boolean;
  /** Whether a hook of LEMON has run in the session (section 4.13); an older host does not say. */
  hooked?: boolean;
  /** Absent when LEMON read all of the session. */
  unread?: Unread;
  episodes: number[];
  host: string;
  seq: number;
}

/** The work one instruction started inside a session (section 3.1). */
export interface Episode {
  id: number;
  number: number;
  workspace: string;
  session: number;
  actor: Actor;
  title: string;
  instruction: number | null;
  via: PromptVia | null;
  state: "running" | "done" | "interrupted";
  started: number;
  ended: number | null;
  counts: { edits: number; commands: number; failures: number };
  verification: Verification;
  /** Its session is a sub-agent's: the agent that started it wrote the instruction. */
  subagent?: boolean;
  seq: number;
}

export interface JournalEvent {
  id: number;
  seq: number;
  workspace: string;
  session: number;
  episode: number | null;
  at: number;
  actor: Actor;
  kind: EventKind;
  summary: string;
  summaryCode: Coded | null;
  files: string[];
  /** Carries the same `kind` as the event. */
  detail: EventDetail;
  call: string | null;
  confidence: Confidence | null;
  step: number | null;
}

export type EventDetail =
  | {
      kind: "prompt";
      text: string;
      via: PromptVia;
      /** Who wrote the words when the person did not: `lemon` for a code Run's retry (9.4). */
      by?: "lemon";
      /**
       * What the agent got, when LEMON put a sentence of its own before the person's words: the
       * reason of a denial that Codex gets as a message (section 8.3). `text` is what they typed.
       */
      sent?: string;
    }
  | {
      kind: "message";
      text: string;
      phase: "final" | "commentary" | null;
      /** The sub-agent that said it (its `Task` call or its thread): never the session's reply. */
      subagent?: string;
      /** The turn ended with it while a sub-agent works on in the background (section 9.2). */
      background?: true;
    }
  | {
      kind: "read";
      paths: string[];
      /** The tool of a search and what it looked for; both absent for the read of a file. */
      tool?: string;
      pattern?: string;
      /** Its request waits, let nothing through, or it failed: the agent has read nothing. */
      notRead?: boolean;
      /** It ran and failed: there is no such file, for example. */
      failed?: boolean;
      /** Cursor read the file by itself before an edit: it is no call of the agent's. */
      look?: boolean;
      declined?: boolean;
      unanswered?: boolean;
      declinedBy?: string;
      subagent?: string;
    }
  | {
      kind: "edit";
      path: string;
      added: number;
      removed: number;
      version: number | null;
      via?: number;
      patch?: string;
      others?: number[];
      subagent?: string;
      /** The file did not exist before this edit. */
      created?: boolean;
      /** No listing of the tree came before its command: HEAD's text stands for the text before. */
      assumedHead?: true;
      /** The tree of the file, when it is not the session's own (a second worktree). */
      tree?: string;
    }
  | {
      kind: "command";
      command: string;
      exitCode: number | null;
      failed: boolean;
      check: boolean;
      /** How the check in it ended, where the end of the command does not say it (section 4.4). */
      result?: "passed" | "failed" | "untold";
      output: string;
      durationMs: number | null;
      /** The command was denied before it ran. */
      declined: boolean;
      unanswered?: boolean;
      /** Who denied it, as the agent names it (`user_reject`, `config`); absent when it does not. */
      declinedBy?: string;
      terminal?: string;
      /** The tree the person typed it in, when it is not the session's own. */
      tree?: string;
      uncertain?: boolean;
      subagent?: string;
      /** The shell the agent wrote it for, where the agent names one (Claude Code's tools `Bash` and `PowerShell`). */
      shell?: "bash" | "powerShell";
    }
  | {
      kind: "tool";
      name: string;
      input: unknown;
      failed: boolean;
      declined: boolean;
      waitedMs?: number;
      unanswered?: boolean;
      declinedBy?: string;
      subagent?: string;
    }
  | {
      kind: "commit";
      sha: string;
      subject: string;
      branch: string | null;
      relinked: boolean;
      /** Sessions whose commands can have made it, while none of them did for certain. */
      candidates?: number[];
      /** The command of the session that ran when it was made, which does not say that it commits. */
      during?: string;
      /** The tree it was made in, in a `git` session of another tree. */
      tree?: string;
    }
  | { kind: "decision"; decision: number; action: "created" | "confirmed" | "replaced" | "retired" }
  | {
      kind: "session";
      phase: "start" | "stop" | "end" | "paused" | "interrupted" | "resumed";
      reason: string | null;
    }
  | {
      kind: "approval";
      approval: string;
      phase: "requested" | "decided" | "expired" | "cancelled";
      decision: ApprovalDecision | null;
      /** Of a question the person answered (`decided`): what was asked. */
      question?: string;
      /** What they answered, an option by its label; null when they let the agent decide. */
      answer?: string | null;
      /** Codex marked the answer as a secret: LEMON keeps it out of the timeline (`answer` null). */
      secret?: boolean;
    }
  | { kind: "model"; from: string | null; to: string; reason: string | null }
  | {
      kind: "subagent";
      phase: "start" | "end";
      agent: string;
      description: string;
      type: string | null;
      /** How it ended when it did not complete, in the agent's own word (`failed`, `killed`). */
      status?: string;
    }
  | { kind: "risk"; signal: RiskSignal }
  | { kind: "revert"; revert: string; target: RevertTarget; files: string[]; partial?: string[] }
  | {
      kind: "telemetry";
      name: string;
      attributes: Record<string, string | number | boolean>;
      subagent?: string;
    }
  | {
      kind: "usage";
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      cacheWrite5m?: number;
      cacheWrite1h?: number;
      reasoning: number;
      costUsd: number | null;
      model: string | null;
    };

export type EventKind = EventDetail["kind"];

/** A stored file content (section 3.1). */
export interface Version {
  id: number;
  workspace: string;
  tree: string;
  path: string;
  seq: number;
  event: number | null;
  hash: string;
  origin: "baseline" | "event" | "outside";
}

/** Who wrote lines `start`..`end` (1-based, inclusive) of a file (sections 13.8 and 18). */
export interface BlameRange {
  start: number;
  end: number;
  event: number | null;
  session: number | null;
  episode: number | null;
  actor: Actor | null;
  at: number | null;
  exact: boolean;
  confidence: Confidence | null;
  unattributed: boolean;
}

export interface Decision {
  id: number;
  number: number;
  workspace: string;
  key: string;
  value: string;
  status: DecisionStatus;
  actor: Actor;
  session: number | null;
  episode: number | null;
  event: number | null;
  rationale: string | null;
  paths: string[];
  supersedes: number | null;
  replacedBy: number | null;
  created: number;
  confirmed: number | null;
  seq: number;
}

export type DecideAction = "create" | "confirm" | "replace" | "retire";

/** A spool file of `lemonade-host record` (section 4.1) or of the MCP server without a host (section 10.4). */
export interface SpoolDocument {
  v: 1;
  source: "claude-code" | "codex" | "cursor" | "mcp";
  phase: "pre" | "post";
  at: number;
  cwd: string;
  pid: number;
  payload: Record<string, unknown>;
  files: { path: string; text: string | null; hash: string | null; size: number | null }[];
}

/** A command the person started in a VS Code terminal: no event, only until its end is told. */
export interface TerminalStart {
  root: string;
  cwd: string;
  command: string;
  startedAt: number;
  terminal: string;
}

/** A command the person ran in a VS Code terminal (section 4.11). */
export interface TerminalRecord {
  root: string;
  cwd: string;
  command: string;
  confidence: "low" | "medium" | "high";
  exitCode: number | null;
  /** With `exitCode` null only: the command failed and its shell told no code (PowerShell). */
  failed?: true;
  startedAt: number;
  endedAt: number;
  output: string;
  terminal: string;
}

/**
 * What the host reads in the `detail` of an event of `journal.ingest`, by kind (the table of
 * section 21.1): it refuses a call with any other key, or with a value of another type.
 */
export interface IngestDetails {
  /** `text`: the whole prompt, when `summary` is its first line. */
  prompt: { text?: string };
  message: { text?: string; phase?: "final" | "commentary" };
  /** Without `exitCode` and `failed` the result was not told: no passed check and no failed one. */
  command: {
    command?: string;
    exitCode?: number | null;
    failed?: boolean | null;
    output?: string;
    durationMs?: number | null;
  };
  tool: { name?: string; input?: unknown; failed?: boolean };
  step: {
    stepKind?:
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
  };
  edit: Record<string, never>;
}

/** One event of an external tool for `journal.ingest` (section 21.1). */
export type IngestEvent = {
  [Kind in keyof IngestDetails]: {
    kind: Kind;
    summary: string;
    at?: number;
    detail?: IngestDetails[Kind];
    files?: string[];
  };
}[keyof IngestDetails];

export type TranscriptDaemon = "absent" | "connected" | "failed";

/** A transcript LEMON reads (section 11.1). */
export interface TranscriptCursor {
  path: string;
  session: number;
  tool: Tool;
  lines: number;
  updated: number;
}

/** A past session found by `transcript.list` (section 11.5). */
export interface PastSession {
  tool: Tool;
  path: string;
  session: string;
  started: number;
  updated: number;
  title: string;
  /** Null when the file is long and was not read whole: its prompts are not counted. */
  prompts: number | null;
  imported: boolean;
  /** The file's size in bytes. */
  size?: number;
  /** Cursor only: the file is a Cursor app chat rather than a cursor-agent session. */
  appChat?: boolean;
}

/** What `journal.since` returns (section 22.1). */
export interface JournalSince {
  events: JournalEvent[];
  sessions: Session[];
  episodes: Episode[];
  decisions: Decision[];
  steps: Step[];
  approvals: Approval[];
  questions: Question[];
  runs: CodeRun[];
  flow: { revision: number } | null;
  last: number;
}

/** When the newest hook of each agent ran on the host's machine (Unix ms), null while none has. */
export interface HooksHeard {
  "claude-code": number | null;
  codex: number | null;
  cursor: number | null;
}

/** Params and results of the journal and transcript methods (section 22.1), by method name. */
export interface JournalMethods {
  "journal.status": {
    params: Record<string, never>;
    result: {
      seq: number;
      spoolPending: number;
      spoolBad: number;
      workspaces: number;
      transcripts: number;
      daemon: TranscriptDaemon;
      otlp: { port: number; received: number; rejected: number } | null;
      /** Absent on a host from before the field. */
      hooks?: HooksHeard;
      schema: number;
    };
  };
  "journal.workspaces": { params: Record<string, never>; result: { workspaces: Workspace[] } };
  /**
   * `tree`: the tree of the checkout `root` is in, as `Session.tree` names it, "" for the main
   * checkout. A host older than the field leaves it out.
   */
  "journal.open": { params: { root: string }; result: Workspace & { tree?: string } };
  "journal.since": {
    params: { workspace: string; after: number; limit: number };
    result: JournalSince;
  };
  "journal.wait": {
    params: { after: number; timeoutMs: number };
    result: { seq: number; changed: string[] };
  };
  "journal.sessions": {
    params: { workspace: string; limit: number; before?: number; host?: string };
    result: { sessions: Session[] };
  };
  "journal.session": {
    params: { workspace: string; id: number; before?: number; limit?: number };
    result: {
      session: Session;
      episodes: Episode[];
      events: JournalEvent[];
      decisions: Decision[];
      steps: Step[];
      approvals: Approval[];
      questions: Question[];
      /** Every risk signal of the session (section 16.3); absent from an older host. */
      signals?: RiskSignal[];
      /** Absent from an older host and in a page of earlier events (`before`). */
      editing?: ShownEdit | null;
    };
  };
  "journal.episodes": {
    params: { workspace: string; limit: number; before?: number; session?: number };
    result: { episodes: Episode[] };
  };
  "journal.episode": {
    params: { workspace: string; id: number };
    result: {
      episode: Episode;
      session: Session;
      events: JournalEvent[];
      decisions: Decision[];
      steps: Step[];
    };
  };
  "journal.blame": {
    params: { workspace: string; tree: string; path: string; text: string };
    result: { ranges: BlameRange[]; known: boolean };
  };
  "journal.version": {
    params: { workspace: string; id: number };
    /** `unrecorded`: nobody can say what the file was before the version, so `previous` is null. */
    result: { version: Version; text: string | null; previous: string | null; unrecorded?: true };
  };
  /** A file of the checkout `tree` (the workspace itself without it) as it is on the disk now. */
  "journal.file": {
    params: { workspace: string; path: string; tree?: string };
    result: {
      path: string;
      tree: string;
      /** Null for a file that is binary, not UTF-8 or above 2 MiB. */
      text: string | null;
      /** SHA-256 of the bytes; null above 2 MiB. */
      hash: string | null;
      size: number;
    };
  };
  "journal.decisions": { params: { workspace: string }; result: { decisions: Decision[] } };
  "journal.decide": {
    params: {
      workspace: string;
      change: string;
      action: DecideAction;
      id?: number;
      key?: string;
      value?: string;
      rationale?: string;
      paths?: string[];
    };
    result: { decision: Decision };
  };
  "journal.record": {
    params:
      /** `at`: when it was saved, of one no host took then; without it, now. */
      | { source: "vscode"; payload: { root: string; path: string; text: string; at?: number } }
      | {
          source: "git";
          /** `at`: when it was made; without it, now. */
          payload: {
            root: string;
            sha: string;
            subject: string;
            refs: string;
            files: string[];
            at?: number;
          };
        }
      | { source: "terminal"; payload: TerminalRecord }
      /** Answers `stored` 0. An older host refuses it (`invalid`). */
      | { source: "terminalStart"; payload: TerminalStart }
      | { source: "claude-code" | "codex" | "cursor" | "mcp"; payload: SpoolDocument };
    result: { stored: number };
  };
  "journal.ingest": {
    params: {
      workspace: string;
      tool: string;
      session: string;
      events: IngestEvent[];
      change: string;
    };
    result: { session: number; episode: number | null; stored: number };
  };
  "transcript.status": {
    params: Record<string, never>;
    result: {
      transcripts: TranscriptCursor[];
      unknown: Record<string, number>;
      daemon: TranscriptDaemon;
    };
  };
  "transcript.list": {
    params: { workspace: string; tool: Tool };
    /** `unread` counts the files that say nothing LEMON can read; absent when there is none. */
    result: { sessions: PastSession[]; unread?: number };
  };
  "transcript.import": {
    params: { workspace: string; path: string; change: string };
    result: { session: number; episodes: number; events: number; edits: number };
  };
}

export type JournalMethod = keyof JournalMethods;
