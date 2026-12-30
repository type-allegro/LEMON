// What the window shows and asks for (docs/desktop.md section 9). Field names are those of the Rust
// structs in host/src/app/model.rs.
import type { ChangeFile } from "./changes.ts";
import type { CodeRunRest } from "./coderun.ts";
import type { Actor, Coded, Tool } from "./journal.ts";
import type { Plan } from "./plan.ts";
import type {
  Approval,
  ApprovalDecision,
  ApprovalRule,
  RiskSignal,
  RuleRequest,
} from "./session.ts";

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
  checks: CheckCommand;
  /** Whether its new conversations join by themselves (section 5.2): from its first call on. */
  joins: boolean;
  /**
   * The repository it is a folder of, the same on every computer: the commit its history begins with
   * (docs/inside.md section 9.3). Null without a repository or a commit. Absent from a host that
   * does not say.
   */
  repo?: string | null;
}

/** The check command of a project (docs/desktop.md section 12.2): `set`, else `found`. */
export interface CheckCommand {
  /** The one the person set. */
  set: string | null;
  /** The one LEMON finds in the folder. */
  found: string | null;
}

/** A file that differs from the last commit, as it stands in the folder. */
export interface GitFile {
  path: string;
  /** `conflict`: a merge left more than one version of it. */
  status: "added" | "modified" | "deleted" | "conflict";
}

/** Where a push of the branch goes. */
export interface GitTarget {
  remote: string;
  branch: string;
  /** False when the branch follows none yet: from the push on it follows this one. */
  follows: boolean;
  /** Commits the remote does not have, and commits only the remote had when git asked it last. */
  ahead: number;
  behind: number;
}

export interface GitStatus {
  /** `empty`: it has no commit yet. */
  repository: "none" | "empty" | "ready";
  branch: string | null;
  /** Null when a push goes nowhere: `refused.push` says why. */
  target: GitTarget | null;
  /**
   * The remotes a push can name, when the branch follows none and the repository has several: then
   * `target` is null and `git.push` takes one of them as `remote`. Empty in every other case, absent
   * from an older host.
   */
  remotes?: string[];
  /** Why a commit of any file, and why a push, would be refused now; null when it would not. */
  refused: { commit: Coded | null; push: Coded | null };
  /** Who commits. Where one is null, `git.commit` and `git.init` need it from the person. */
  name: string | null;
  email: string | null;
  /** The first 5,000 files by name, and how many there are more. */
  files: GitFile[];
  more: number;
}

/** A branch that has commits which the checked-out branch lacks (`git.branches`). */
export interface Branch {
  /**
   * What `branch.preview` and `branch.apply` take: `topic` for a branch of the repository,
   * `origin/topic` for one of a remote.
   */
  name: string;
  /** Its remote, which had it so when git asked last; null for a branch of the repository. */
  remote: string | null;
  /** Its newest commit, with its title and its time. */
  commit: string;
  title: string;
  at: number;
  /** Commits it has that the checked-out branch lacks, and commits of that one that it lacks. */
  ahead: number;
  behind: number;
  /** The folder that has it checked out; null when none has. */
  worktree: {
    path: string;
    /** The conversation whose agent has a turn there now; null when LEMON knows of none. */
    call: CallId | null;
    /** The Run whose copy it is, until that is applied or discarded. */
    run: string | null;
  } | null;
}

export interface Branches {
  /** The checked-out branch; null when none is. */
  into: string | null;
  /** The one with the newest commit first, 200 at most, and how many there are more. */
  branches: Branch[];
  more: number;
  /** When git asked a remote last; null when it never did, and when the last time failed. */
  fetched: number | null;
  /** Why no branch at all can be applied now, and why `git.fetch` would be refused; else null. */
  refused: { apply: Coded | null; fetch: Coded | null };
}

/** What applying a branch to the checked-out one would do (`branch.preview`). */
export interface BranchPreview {
  branch: string;
  /** The checked-out branch. */
  into: string;
  /** Names the newest commits of both, for `branch.apply`. */
  digest: string;
  /** `forward`: `into` only moves to the newest commit of `branch`. `merge`: a merge commit is made. */
  how: "forward" | "merge";
  /** The commits that come in, the newest first, 200 at most, and how many there are more. */
  commits: { commit: string; title: string; author: string; at: number }[];
  moreCommits: number;
  /**
   * What happens to the files of the folder: the first 5,000 by name, and how many there are more. With
   * `conflicts` there is no result, and it is what the branch itself changed.
   */
  files: ChangedPath[];
  moreFiles: number;
  /** The files git cannot merge: both sides changed the same lines, or one deleted what the other changed. */
  conflicts: string[];
  /** Why `branch.apply` would be refused now; null when it would not. */
  refused: Coded | null;
}

/** What `branch.apply` and `git.pull` did. */
export interface BranchApplied {
  /** The branch that came in; for a pull the one of the remote, such as `origin/main`. */
  branch: string;
  into: string;
  /** `none`: a pull found nothing that `into` lacks. */
  how: "forward" | "merge" | "none";
  /** The commit `into` is at now. */
  commit: string;
  /** How many commits of `branch` came in, a merge commit not among them. */
  commits: number;
  /** What it changed in the folder: the first 5,000 files, and how many there are more. */
  files: ChangedPath[];
  moreFiles: number;
}

/** What a first commit of a folder would take (`git.look`). */
export interface GitLook {
  repository: "none" | "empty";
  files: number;
  bytes: number;
  /** `git.init` refuses more files than these. */
  most: number;
  /**
   * Folders that are usually not committed and are not ignored, all of one name together, the one with
   * the most files first. `files` and `bytes` above count them too.
   */
  folders: { name: string; files: number; bytes: number }[];
  /** The other files whose name says that they hold a secret. */
  secrets: string[];
  name: string | null;
  email: string | null;
}

export type CallState = "working" | "waiting" | "idle" | "ended";
/** The name of a called conversation everywhere: `<agent>/<conversation>`. */
export type CallId = string;

/** How LEMON reaches a conversation (docs/inside.md section 3). */
export interface Reach {
  /**
   * `lemon`: LEMON runs its agent (work started in the app, and a called conversation LEMON went on
   * with). `daemon`: Codex's shared daemon takes LEMON's messages. `hooks`: its own program runs it,
   * and a hook of LEMON runs before each of its tool calls, where a pause and a stop hold. `none`:
   * nothing of LEMON reaches it while it works, so it has no pause and no stop.
   */
  by: "lemon" | "daemon" | "hooks" | "none";
  /**
   * What a message does now. `now`: it is taken at once. `tool`: at the agent's next tool call.
   * `turn`: when the turn that runs has ended, and LEMON goes on with the conversation then.
   * `takes`: LEMON goes on with the conversation now, and the message is its next turn. `never`:
   * nothing takes it, and `why` says so.
   */
  send: "now" | "tool" | "turn" | "takes" | "never";
  /** The host's sentence for `never`, null otherwise. */
  why: Coded | null;
  /**
   * The pause or the stop of the person that holds now, whatever runs the conversation: `pause` from
   * the press until `Continue` or a message, `stop` until the turn has ended.
   */
  hold: "pause" | "stop" | null;
}

/** A usage limit that ended a turn of a conversation (docs/inside.md section 10). */
export interface Limit {
  /** When the record of the agent told of it. */
  at: number;
  /** The agent's own sentence, as its record has it. */
  text: string;
  /** When the agent is free again, where its record says so without a doubt; else null. */
  until: number | null;
}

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
  reach: Reach;
  /**
   * Its last turn ended at a usage limit of its agent; null once a later turn began, and when it
   * ended otherwise. Absent from a host that does not say.
   */
  limit?: Limit | null;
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
  /**
   * The permission modes Claude Code suggests with this request, by its own names and in its order
   * (`acceptEdits`), for `mode` of `approval.decide`: `Allow` and `Start` can take one along. Empty when
   * it suggests none, for every other agent, and when the request cannot be allowed here any more
   * (section 7.3). Absent from an older host.
   */
  modes?: string[];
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
  /**
   * The last message of its agent in this turn, for a request that has neither `plan` nor `text`. It is
   * no plan: a card says what it is. Null for every other request, and when the record has none
   * (section 7.5). Absent from an older host.
   */
  lastMessage?: string | null;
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
  /** Of what a partial approval left out (docs/inside.md section 5); absent for every other result. */
  rest?: CodeRunRest;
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

/** What a command of a conversation wrote, as the record of that conversation has it. */
export interface Output {
  /** The command as the agent ran it; null where the record does not have it. */
  command: string | null;
  /** The end of what it wrote, 256 KiB at most. Null where the record has no output for it. */
  text: string | null;
  /** How many bytes it wrote before `text` begins: 0 when `text` is all of it. */
  before: number;
  /** The code it ended with; null where the record does not say, and while it runs. */
  exit: number | null;
  /** How long it ran, in ms; null where the record does not say. */
  took: number | null;
}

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

/** This computer shown to another one for ten minutes (docs/inside.md section 9.2). */
export interface PairOffer {
  /**
   * Where the other computer finds this one, each with the port and the likeliest first:
   * `100.64.1.7:47110`. One of them is typed there.
   */
  addresses: string[];
  /** Eight letters and digits. The page writes them in two groups of four. */
  code: string;
  /** When it ends. */
  until: number;
}

/** A computer this one is paired with, as its host keeps it. */
export interface Paired {
  /** `h-` and sixteen hex digits of its key (docs/remote.md section 2). */
  ref: string;
  /** How it named itself. */
  name: string;
  /** Where its host is reached. */
  address: string;
}

/**
 * A paired computer as a host names it where it keeps something about it: the `ref` of a `Paired`,
 * and its name for a sentence.
 */
export interface Far {
  computer: string;
  name: string;
}

/** A call of a plan tool that waits to be carried to the computer of its plan (section 9.3). */
export interface PlanCarry {
  /** Names it for `plan.carried`. */
  id: string;
  /** The repository of its project (`Project.repo`). */
  repo: string;
  /** The tool and what the agent gave it, as the plan tools take them (docs/desktop.md chapter 8). */
  tool: string;
  args: unknown;
  /** The conversation that calls. */
  from: { agent: Tool; conversation: string; title: string };
}

/** What the host needs of the settings. */
export interface HostSettings {
  /**
   * How long a request of Codex waits in the window. 86400000 is `Until I answer`: then the hook of
   * Codex has a longer limit, which Connect writes and Codex asks once to trust (sections 4.5, 7.6).
   */
  codexWaitMs: 30000 | 60000 | 120000 | 300000 | 540000 | 86400000;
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
  /** 0 for a conversation that joined. */
  times: number;
  /**
   * Set while nobody called in the conversation: its project joins (section 5.2). `told` when its agent
   * has had the text of section 5.4.
   */
  joined?: "untold" | "told";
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
   * Turns it on or off that the new conversations of a project join by themselves (section 5.2). Those
   * that joined stay.
   */
  "app.joins": {
    params: { project: string; joins: boolean; change: string };
    result: Record<string, never>;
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
  /** The check command of a project (section 12.2). An empty one takes away what the person set. */
  "app.checks": {
    params: { project: string; command: string; change: string };
    result: CheckCommand;
  };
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
  /**
   * What a command wrote (docs/inside.md section 10). `event`: a `run` or a `check` of `app.events`. The
   * host reads it from the record of the conversation when it is asked, and stores none of it.
   */
  "app.output": { params: { project: string; event: number }; result: Output };
  /**
   * The text of the person for a file of the project's folder (docs/inside.md section 10). `was`: the
   * hash `journal.file` gave for what the view read. The file is written only while it still has that
   * hash, through a temporary name and a rename, and the save is a change of the person. Text files of
   * 1 MiB at most.
   */
  "file.write": {
    params: { project: string; path: string; text: string; was: string; change: string };
    result: { hash: string; size: number };
  };
  /**
   * The branch, where a push of it goes, who commits, and the files that differ from the last commit,
   * or those of `files` that do. It changes nothing.
   */
  "git.status": { params: { project: string; files?: string[] }; result: GitStatus };
  /**
   * One commit of these files as they stand in the folder, and of nothing else. `name` and `email` are
   * kept in the configuration of this repository.
   */
  "git.commit": {
    params: {
      project: string;
      message: string;
      files: string[];
      name?: string;
      email?: string;
      change: string;
    };
    result: { commit: string; files: GitFile[] };
  };
  /**
   * Opens the offer to pair (docs/inside.md section 9.2), or answers the one that is open. `name`:
   * how this computer is called on the other one. `addresses`: those of this computer to listen at,
   * without a port. `replace`: the paired computer whose place the new pairing takes.
   */
  "pair.offer": {
    params: { name: string; addresses: string[]; replace?: string };
    result: PairOffer;
  };
  "pair.cancel": { params: Record<string, never>; result: Record<string, never> };
  /** Pairs with the computer that shows this address and this code. */
  "pair.join": {
    params: { name: string; address: string; code: string; replace?: string; change: string };
    result: Paired;
  };
  /** `reachable`: the host does not end when its window is gone (`Stay reachable`). */
  "pair.list": {
    params: Record<string, never>;
    result: { computers: Paired[]; offer: PairOffer | null; reachable: boolean };
  };
  /** Forgets a paired computer on this one. */
  "pair.remove": { params: { ref: string; change: string }; result: Record<string, never> };
  /**
   * The calls of plan tools that wait here for the computer of their plan (docs/inside.md section
   * 9.3), after at most `wait` ms when there is none. `plans`: where the plan of a repository lives,
   * as the window that asks sees it; the host keeps that. A call that was given out and is not
   * answered within 20 s is given out again.
   */
  "plan.carry": {
    params: { plans: ({ repo: string } & Far)[]; wait?: number };
    result: { calls: PlanCarry[] };
  };
  /** The answer of the plan's computer to a call that was carried there, or why there is none. */
  "plan.carried": {
    params: { id: string; answer: { result: unknown } | { refused: Coded } };
    result: Record<string, never>;
  };
  /**
   * Does a plan tool for a conversation of another computer, in the plan of the project here whose
   * repository is `repo`. `change` is the `id` of the call, so that it is done once.
   */
  "plan.far": {
    params: {
      repo: string;
      tool: string;
      args: unknown;
      from: PlanCarry["from"] & Far;
      change: string;
    };
    result: unknown;
  };
  /**
   * The plan of this project gives way to the one of another computer: it is kept as replaced, and
   * the conversations here report to that computer from then on.
   */
  "plan.yield": {
    params: { project: string; to: Far; change: string };
    result: Record<string, never>;
  };
  "pair.reachable": { params: { on: boolean; change: string }; result: { on: boolean } };
  /**
   * A rule the person makes without a request (docs/inside.md section 6). It allows the commands that
   * begin with these words, or the edits of this file or below this folder of the project.
   * `project`: where it counts, null for all projects. The host makes one rule for each agent whose
   * tool has a name of its own, and answers them.
   */
  "rule.add": {
    params: {
      project: string | null;
      what: { command: string } | { path: string };
      change: string;
    };
    result: { rules: ApprovalRule[] };
  };
  /** The branch goes to its `GitTarget`. `commits` is 0 when the remote had them all. */
  "git.push": {
    /** `remote`: one of `GitStatus.remotes`. The branch follows its branch of that remote from then on. */
    params: { project: string; remote?: string; change: string };
    result: { remote: string; branch: string; commits: number };
  };
  /**
   * The branches with something new for the checked-out one: those of the repository, and those of its
   * remotes as git knows them since it asked last. It asks no network and changes nothing.
   */
  "git.branches": { params: { project: string }; result: Branches };
  /**
   * Asks the remotes for their branches, and forgets those that are gone there. `fetched`: when that
   * was. `changed`: how many branches of the remotes are new, gone or at another commit.
   */
  "git.fetch": {
    params: { project: string; change: string };
    result: { fetched: number; changed: number };
  };
  /**
   * Asks the remote for the branch that a push goes to (`GitTarget`), and brings it into the
   * checked-out one as `branch.apply` does. It pushes nothing.
   */
  "git.pull": {
    /**
     * `remote`: one of `GitStatus.remotes`, for a branch that follows none: its branch of the same
     * name there is asked. `name` and `email`: as `branch.apply` takes them.
     */
    params: { project: string; remote?: string; name?: string; email?: string; change: string };
    result: BranchApplied;
  };
  /** `branch`: the `name` of a `Branch`. It changes nothing. */
  "branch.preview": { params: { project: string; branch: string }; result: BranchPreview };
  /**
   * Brings the branch into the checked-out one, whole or not at all. `digest`: the one of the preview.
   * When one of the two has moved since, it is refused with `branch.refused.moved`.
   */
  "branch.apply": {
    /**
     * `name` and `email`: who makes the merge commit, where git has none of its own
     * (`GitStatus.name`, `GitStatus.email`). Both are stored for the repository, as a commit stores them.
     */
    params: {
      project: string;
      branch: string;
      digest: string;
      name?: string;
      email?: string;
      change: string;
    };
    result: BranchApplied;
  };
  /**
   * Makes a branch whose newest commit has the files of the folder as an undo would leave them
   * (docs/inside.md section 8): `preview` and `digest` are those of `revert.preview`. The folder, its
   * index and the checked-out branch stay as they are. `files`: how many differ from the folder.
   */
  "branch.at": {
    params: { project: string; preview: string; digest: string; change: string };
    result: { branch: string; commit: string; files: number };
  };
  /** `root` is the folder of a project that is no repository or has no commit. It changes nothing. */
  "git.look": { params: { root: string }; result: GitLook };
  /**
   * The repository where there is none, and one commit of everything that is not ignored. `ignore`: names
   * and paths that go into `.gitignore` first. `files`: how many files the commit has.
   */
  "git.init": {
    params: { root: string; ignore: string[]; name?: string; email?: string; change: string };
    result: { commit: string; branch: string; files: number };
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
  /** With `allow` alone: one of the request's `modes`, which Claude Code works in from then on. */
  mode?: string;
  change: string;
}
