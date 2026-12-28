// What the window shows and asks for (docs/desktop.md section 9). Field names are those of the Rust
// structs in host/src/app/model.rs.
import type { ChangeFile } from "./changes.ts";
import type { Actor, Coded, Tool } from "./journal.ts";
import type { Plan } from "./plan.ts";
import type { Approval, ApprovalDecision, RiskSignal, RuleRequest } from "./session.ts";

/** A folder whose conversations called LEMON. */
export interface Project {
  /** The engine's workspace. */
  id: string;
  name: string;
  /** The folder above, when another project has the same name. */
  above: string | null;
  root: string;
  branch: string | null;
  git: boolean;
  /** When a conversation of it called last, and when it was on screen last. */
  called: number;
  opened: number | null;
  /** Requests that wait. */
  waiting: number;
}

export type CallState = "working" | "waiting" | "idle" | "ended";
/** The name of a called conversation everywhere: `<agent>/<conversation>`. */
export type CallId = string;

export interface Call {
  id: CallId;
  project: string;
  /** `app`: started in the window (section 12.10), `called`: with `/lemon app` in a conversation. */
  origin: "called" | "app";
  /**
   * The Run its work stands in, null for every other conversation. A result that was checked again on
   * a newer folder goes on in another Run, and this is the newest.
   */
  run: string | null;
  agent: Tool;
  /** The agent's own session ID. */
  conversation: string;
  /** The engine's session, null until something of it was read. */
  session: number | null;
  title: string;
  state: CallState;
  called: number;
  ended: {
    at: number;
    /** `cleared`: a new conversation began in its place; `switched`: another one was opened. */
    how: "closed" | "cleared" | "switched" | "gone";
  } | null;
  /** The command that goes on with it, such as `claude --resume <id>`. */
  resume: string | null;
  /** The first lines are still being read (section 6.2): 0 to 1, null when all is read. */
  reading: number | null;
}

/** What `Always` would cover, made by the host from the request (section 7.9). */
export interface Offer {
  text: Coded;
  rule: RuleRequest;
}

export type RequestAnswer = "allow" | "always" | "deny" | "terminal" | "pass" | "answer" | "later";

/** Something an agent waits for (section 7), as a card shows it. */
export interface AppRequest {
  id: string;
  kind: "tool" | "question" | "plan" | "apply" | "conflict";
  /**
   * What answers it: `approval.decide` or `question.answer` with `id`; for work in copies
   * `coderun.approve` or, for a `conflict`, `coderun.resolve` with the `run` of its detail.
   */
  via: "approval" | "question" | "run";
  project: string;
  call: CallId | null;
  session: number | null;
  agent: Tool;
  /** All of them where the work of several is asked about, `agent` first. Absent for one. */
  agents?: Tool[];
  /** The kind of the sub-agent that asks, such as `Explore`, empty when it is not known (section 7.10). */
  subagent: string | null;
  /** The step of the plan its conversation works on. */
  step: string | null;
  title: Coded;
  at: number;
  /** `terminal`: it is asked there now and has no buttons here (section 7.6). */
  where: "window" | "both" | "terminal";
  /** The agent asked and works on without the answer (section 7.4): nothing else waits. */
  goesOn?: true;
  can: RequestAnswer[];
  offers: Offer[];
  detail: ToolDetail | QuestionDetail | PlanDetail | ApplyDetail | ConflictDetail;
  state: "open" | "ended";
  ended: {
    at: number;
    how: "allowed" | "denied" | "answered" | "stopped" | "gone";
    by: "window" | "terminal" | "rule" | "agent";
    text: Coded;
  } | null;
}

/** The rows of section 7.13. A row that is not known is null. */
export interface ToolDetail {
  kind: "tool";
  what: Approval["kind"];
  name: string;
  command: string | null;
  cwd: string | null;
  files: { path: string; added: number; removed: number }[];
  diff: string | null;
  input: unknown;
  /** The agent's own words. */
  reason: string | null;
  /** LEMON's reading of the command. */
  connects: Coded | null;
  changes: Coded | null;
  undo: Coded | null;
  risk: RiskSignal[];
  rule: Coded | null;
}

export interface QuestionDetail {
  kind: "question";
  questions: {
    text: string;
    header: string | null;
    options: { label: string; about: string | null }[];
    several: boolean;
    /** The agent marked the answer as a secret: the letters are not shown. */
    secret?: boolean;
  }[];
  why: string | null;
}

export interface PlanDetail {
  kind: "plan";
  /** The proposed plan; null when the agent wrote a text and reported no steps. */
  plan: string | null;
  text: string | null;
  steps: number;
  size: number;
  /** The agent that proposes it, then the others whose conversations work in the project. */
  agents: Tool[];
  /** The decisions it keeps, in the person's words. */
  keeps: string[];
}

export interface ApplyDetail {
  kind: "apply";
  run: string;
  files: { path: string; added: number; removed: number; reason: string | null }[];
  checks: Coded | null;
  /** The folder of the project changed since the copy was made. */
  changed: boolean;
  /** Those of its files that other work in progress changed too; null when that is not known. */
  shared: string[] | null;
  /** Why it cannot be applied now, null when it can. */
  blocked: Coded | null;
}

/**
 * A file that two agents changed at the same lines, each in a copy of its own (section 7.14).
 * `coderun.resolve` answers it: with the `agent` of a side, or `agent-merge` to have them combined.
 */
export interface ConflictDetail {
  kind: "conflict";
  run: string;
  path: string;
  sides: {
    /** The letter of the agent in its Run. */
    agent: string;
    /** Whose work the version holds. */
    tools: Tool[];
    /** What it answers for the example the title asks about, null without one. */
    answer: string | null;
    /** The agent's own words about its version. */
    says: string | null;
  }[];
  /** How many checks run on the merged result; null when nobody counted them. */
  checks: number | null;
}

/** What one version of a file shows in a comparison: its lines at each place, and its checks. */
export interface Version {
  /** `start`: the number of the first line in this version. */
  places: { start: number; lines: string[] }[];
  checks: { passed: number; total: number } | null;
}

/** Two versions of one file beside the state both began with (section 12.10). */
export interface Comparison {
  run: string;
  path: string;
  /** The function the first place lies in, such as `parseDate()`. */
  symbol: string | null;
  /** All files the merge could not put together, in their order. */
  files: {
    path: string;
    /** The letter of the version that was taken, `both` for a combined one, null while it waits. */
    taken: string | null;
  }[];
  base: Version;
  sides: (Version & {
    agent: string;
    tools: Tool[];
    says: string | null;
    /** What its agent assumed in this work. */
    assumed: string[];
    attempts: number;
    /** From its beginning to the end of its last attempt, in ms. */
    took: number;
  })[];
  /** What went in, and the first line that came out of each version; null where it was not run. */
  examples: { input: string; base: Shown | null; sides: (Shown | null)[] }[];
}
/** `ok` is false for a command that ended with an error. */
export type Shown = { text: string; ok: boolean };

/** A recorded event as the timeline and the list of events show it (sections 12.5 and 14.6). */
export interface AppEvent {
  id: number;
  at: number;
  /** When it ended; `at` for one that took no time, null while it goes on. */
  until: number | null;
  /** Null for the person's own edits and commits. */
  call: CallId | null;
  actor: Actor;
  /** The kind of the sub-agent that did it. */
  subagent: string | null;
  kind:
    | "prompt"
    | "message"
    | "read"
    | "plan"
    | "edit"
    | "check"
    | "run"
    | "merge"
    | "wait"
    | "commit"
    | "decision"
    | "undo"
    | "session";
  /** Whether it went well; null for what cannot fail and for what goes on. */
  ok: boolean | null;
  /** It was not let through, so nothing of it happened. `ok` is false then. */
  denied?: true;
  /**
   * Of a `prompt` that the agent did not finish: when the person stopped the turn, an error did, or the
   * conversation ended in it. One that did not arrive has the time it was sent at.
   */
  stopped?: number;
  /**
   * Of a `prompt` that its agent has not confirmed in time, so it may or may not have it: `start` where it
   * was to begin a turn, `turn` where it was written into the one that ran.
   */
  unsure?: "start" | "turn";
  /**
   * Of a `prompt` of work in a copy: the conversations that worked at it, those that LEMON gave it to
   * as well. Empty, in the folder too, for a message that did not arrive.
   */
  calls?: CallId[];
  /**
   * Of the first `prompt` of work in a copy, on whose track the whole work stands: when that was cut.
   * Null while it goes on, and once it has a result.
   */
  whole?: number | null;
  text: Coded;
  files: string[];
  /** Those of `files` that it made, and those that it deleted. */
  created: string[];
  deleted: string[];
  /** The lines an edit changed; null for every other kind and where nobody can say. */
  lines: { added: number; removed: number } | null;
  /** How many tests a check passed of how many it ran; null where its output does not say. */
  tests: { passed: number; total: number } | null;
  /** The step of the plan its conversation worked on then. */
  step: string | null;
  /** The instruction it belongs to: the `id` of that `prompt` event. */
  prompt: number | null;
}

/** How a file changed, from before all of it to after it. */
export interface ChangedPath {
  path: string;
  status: ChangeFile["status"];
  added: number;
  removed: number;
}

/** What one task changed in the folder of the project (section 12.7): a line of `Changes today`. */
export interface ChangeSet {
  /**
   * The name of its track in the timeline: `step:<id>`, `prompt:<event>`, `call:<conversation>` or
   * `own` for the person's own edits. With `since` it is a scope of `changes.list`. A track that has
   * the applied result of a Run and edits in the folder too gives two sets, one of them with `run`.
   */
  task: string;
  /** The Run whose result it is; its changes are those of the scope `{ run }`. */
  run: string | null;
  /** When it changed something last. */
  at: number;
  /** In the order they came; empty for the person. */
  agents: Tool[];
  files: ChangedPath[];
  /** All of it was taken back. */
  reverted: boolean;
}

/** With `after`, a part that has not changed since is absent. */
export interface AppState {
  seq: number;
  projects?: Project[];
  calls?: Call[];
  /** Those that wait, of every project, and for a few seconds those that ended. */
  requests?: AppRequest[];
  /** The plan of the project asked for. */
  plan?: Plan | null;
  /** How much of the work that was started in the app still runs, in every project (12.10). */
  running?: number;
  /**
   * The number of the newest change of a Run, in any project: `coderun.list` has another answer when
   * it is another one.
   */
  runs?: number;
  /** What the host says of its records (16.1): it cannot write them now, or a store that could not be read is kept under another name, with its place. Null when there is nothing to say. */
  records?: Coded | null;
}

/** What the host needs of the settings. */
export interface HostSettings {
  codexWaitMs: 30000 | 60000 | 120000 | 300000;
}

export interface AppStorage {
  bytes: number;
  projects: { id: string; bytes: number }[];
}

/** The call file of section 5.3. */
export interface CallFile {
  v: 1;
  agent: Tool;
  conversation: string;
  cwd: string;
  transcript: string | null;
  config: string | null;
  process: { pid: number; start: number } | null;
  called: number;
  times: number;
}

export interface AppMethods {
  "app.attach": {
    params: { pid: number; version: string; visible: boolean };
    result: { version: string; app: number };
  };
  "app.beat": {
    params: { visible: boolean; focused: boolean; project: string | null };
    result: Record<string, never>;
  };
  "app.state": { params: { project?: string; after?: number }; result: AppState };
  /**
   * The newest `limit` events (5,000 at most), those older than the event `before`, or those stored
   * or changed after the journal's `after`; always the oldest first.
   */
  "app.events": {
    params: {
      project: string;
      before?: number;
      after?: number;
      limit?: number;
      /** Only events of these kinds. */
      kinds?: AppEvent["kind"][];
    };
    result: { seq: number; events: AppEvent[]; more: boolean };
  };
  /**
   * Instructions and messages as they were written (section 14.7), where an event has one line of
   * them: 100 events at most. An event that is neither, or of another project, is left out.
   */
  "app.words": {
    params: { project: string; events: number[] };
    result: { words: { event: number; text: string }[] };
  };
  /**
   * What changed in the folder of the project since `since`, for an earlier time up to `until`
   * (section 12.7). `sets`: by task, the last changed first. `files`: what no commit holds yet, the
   * letters and numbers in the tree and on the map.
   */
  "app.changes": {
    params: { project: string; since: number; until?: number };
    result: { sets: ChangeSet[]; files: ChangedPath[] };
  };
  "app.compare": { params: { run: string; path: string }; result: Comparison };
  "app.settings": { params: Partial<HostSettings> & { change?: string }; result: HostSettings };
  "app.empty": { params: { project: string; change: string }; result: AppStorage };
  /** Stops all work that was started in the app (10.3). */
  "app.stop": { params: { change: string }; result: { stopped: number } };
  "app.storage": { params: Record<string, never>; result: AppStorage };
  /**
   * Lists the project of a folder the person chose (12.10), as a call from it does. Only the window's
   * own program calls it: the page names no folder.
   */
  "app.open": { params: { root: string; change: string }; result: { project: string } };
  /** What `Run its checks` runs (section 12.2): `whole` when it is the check of the project. */
  "check.command": {
    params: { project: string; path?: string };
    result: { command: string; whole: boolean } | null;
  };
  /** `event`: the check, which is in `app.events` from its start on. */
  "check.run": {
    params: { project: string; path?: string; change: string };
    result: { event: number };
  };
  "check.stop": { params: { event: number; change: string }; result: Record<string, never> };
  /**
   * What the newest check says of the tests that failed and reach a file (section 14.8): the name of
   * each and the first eight lines its runner wrote about it. Null when none of them failed.
   */
  "check.failed": {
    params: { project: string; path: string };
    result: {
      event: number;
      at: number;
      tests: { path: string; title: string | null; lines: string[] }[];
    } | null;
  };
  "call.open": {
    params: { call: CallFile };
    result: { project: Project; window: boolean; plan: Plan | null };
  };
  "call.event": {
    params: {
      agent: Tool;
      conversation: string;
      event: "start" | "end";
      /** When the hook began. */
      at?: number;
      /** Of the start: `startup`, `resume`, `clear`, `compact`; of the end: the agent's word. */
      reason?: string;
      /** The conversation that begins, when it is another one. */
      next?: string;
    };
    result: { window: boolean; plan: Plan | null };
  };
  "call.list": { params: { project?: string }; result: { calls: Call[] } };
  "call.forget": {
    params: { call: CallId; change: string } | { project: string; change: string };
    result: Record<string, never>;
  };
}

/** `approval.decide` of a card (sections 7.3 to 7.9). */
export interface CardDecision {
  approval: string;
  decision: ApprovalDecision | "terminal";
  reason?: string;
  rule?: RuleRequest;
  /** The question's text to the label, the labels or the words of the person (section 7.4). */
  answers?: Record<string, string | string[]>;
  change: string;
}
