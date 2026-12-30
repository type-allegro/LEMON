// Wire types of code Runs (docs/extension.md sections 14 and 22). Field names are those of the Rust
// structs of host/src/coderun. Coordinator-owned: change only together with the contract.
import type { Coded } from "./journal.ts";

export type RunAgentTool = "claude-code" | "codex";
export type ConflictChoice = null | { agent: string } | "agent-merge" | "editor";

/** What a file is besides its text; `program` is a file that can be run. */
export type FileKind = "file" | "program" | "link" | "submodule";

/** What a change made of a file besides its text; both absent where nobody knows, as in an older host. */
export interface FileKinds {
  /** What the change left; absent for a deleted file. */
  kind?: FileKind;
  /** What it was before, only where that was another kind. */
  was?: FileKind;
}

/** One file a Run changes against its base, as `coderun.preview` and the views list it. */
export interface CodeRunFileChange extends FileKinds {
  path: string;
  status: "added" | "modified" | "deleted";
  added: number;
  removed: number;
  /** The content in the Run's repository, null for a deleted file; absent in a Run of an older host. */
  blob?: string | null;
  /** True when the content is the base's and only the kind changed; absent otherwise and from an older host. */
  same?: boolean;
}

/** One side of a conflict: whose lines they are and the lines between the markers. */
export interface CodeRunSide {
  /** The letter of the agent `coderun.resolve` names to take this side. */
  agent: string;
  /** The letters of every agent whose work the side holds; absent in a Run of an older host. */
  agents?: string[];
  /** What the file is on this side, null for a deleted one; absent in a Run of an older host. */
  kind?: FileKind | null;
  /** Where the link of this side leads, as the link has it; absent for every other kind and from an older host. */
  target?: string;
  lines: string[];
  /** How many more lines the side has than `lines` shows. */
  more?: number;
}

export interface CodeRunAgent {
  id: string;
  letter: string;
  tool: RunAgentTool;
  model: string | null;
  extra: string | null;
  worktree: string;
  branch: string;
  state: string;
  attempt: number;
  attempts: number;
  session: number | null;
  result: {
    commit: string;
    files: number;
    added: number;
    removed: number;
    /** The files of the agent's commit against the base. */
    changes: CodeRunFileChange[];
  } | null;
  verify: {
    exitCode: number | null;
    passed: number | null;
    failed: number | null;
    output: string;
    at: number;
    /**
     * The attempt whose work was checked: a merge is an attempt after it, whose check is the Run's. Null
     * in the record of an older LEMON, absent from an older host.
     */
    attempt?: number | null;
  } | null;
  /** What the agent card says about a failed attempt, or one that retries (section 14.4). */
  failure: Coded | null;
}

/** Of a Run that goes on with what a partial approval left out (section 14.5): whose rest it is. */
export interface CodeRunRest {
  /** The Run whose result was applied in part. */
  of: string;
  /** The files of the result that were applied before, in every part so far. */
  applied: string[];
  /** The files that are left. */
  files: string[];
}

export interface CodeRun {
  id: string;
  number: number;
  workspace: string;
  title: string;
  task: string;
  /**
   * `branch` is the main checkout's branch at start, null when HEAD was detached. `commit` is ""
   * until the background pass has captured the folder (section 14.2). `from`: the branch whose newest
   * commit the copies began at (`coderun.start` with `base`), absent when they began at the folder.
   */
  base: {
    head: string;
    commit: string;
    dirty: boolean;
    digest: string;
    branch: string | null;
    from?: string;
  };
  agents: CodeRunAgent[];
  verify: string | null;
  state: string;
  stage: "work" | "merge" | "verify" | "approve" | "recheck" | "apply";
  /** Why the Run is `blocked`; `needsVerify` waits for the person to set a verify command (section 14.4). */
  block:
    | "mergeConflict"
    | "verifyFailed"
    | "missingCounterpart"
    | "partialFailure"
    | "taskFailed"
    | "needsVerify"
    | null;
  hold: boolean;
  interrupted: boolean;
  merge: {
    state: "pending" | "merged" | "conflict" | "resolving";
    commit: string | null;
    /** How many files the merged tree changes against the base; 0 until merged. */
    files: number;
    /** The letters of the agents merged so far, in merge order. */
    merged: string[];
    /** Why the merge could not go on, or null. */
    error: "worktree" | "commit" | "merge" | null;
    /** The files of the merged tree against the base, once merged. */
    changes: CodeRunFileChange[];
    conflicts: {
      path: string;
      lines: [number, number];
      agents: string[];
      choice: ConflictChoice;
      /** Each side of the first place, or of a file without one (one side deleted it). */
      sides: CodeRunSide[];
      /** Every place of the conflict: its lines in the merged file, markers included, and its sides. */
      places?: { lines: [number, number]; sides: CodeRunSide[] }[];
      resolved: boolean;
      /** The agent that merged the file (`agent-merge`), or null. */
      by: string | null;
    }[];
  };
  verification: {
    passed: boolean;
    command: string;
    exitCode: number | null;
    output: string;
    at: number;
    /** The test counts of all runners' summaries, when they are whole (section 4.4). */
    testsPassed: number | null;
    testsFailed: number | null;
  } | null;
  disposition: string | null;
  /**
   * `rest` is what the person left out of the result: it waits in the Run `successor`. An older host made
   * no such Run, and one before it no `rest`.
   */
  applied: {
    files: string[];
    rest?: string[];
    at: number;
    change: string;
    episode: number;
  } | null;
  /** The Run that goes on with the results of this one: after a recheck, or with the rest of them. */
  successor: string | null;
  /** Absent in every other Run. */
  rest?: CodeRunRest;
  /** What the Run tab says about the last state change, such as a replay that stopped. */
  notice: Coded | null;
  /** When the cancel was confirmed (every process ended); null after a host restart. */
  confirmedAt: number | null;
  stale: boolean;
  /** Up to 5 paths of the folder that changed since the base; empty unless `stale`. */
  stalePaths: string[];
  createdAt: number;
  updatedAt: number;
  seq: number;
  lastEvent: number;
}

/** The event kinds of a Run (section 14.6). */
export type CodeRunEventKind =
  | "run.created"
  | "run.base"
  | "run.baseFailed"
  | "run.state"
  | "run.hold"
  | "run.cancelRequested"
  | "run.interrupted"
  | "agent.assigned"
  | "attempt.queued"
  | "attempt.started"
  | "attempt.ended"
  | "attempt.lost"
  | "agent.result"
  | "agent.verified"
  | "attempt.retry"
  | "merge.recorded"
  | "conflict.resolved"
  | "verification.recorded"
  | "run.approving"
  | "run.approved"
  | "run.applyStopped"
  | "run.applyRepeated"
  | "run.rejected"
  | "run.superseded";

/** One immutable event of a Run, gapless per Run (`docs/runtime.md` section 6). */
export interface CodeRunEvent {
  seq: number;
  at: number;
  kind: CodeRunEventKind;
  body: Record<string, unknown>;
}

interface RunCommand {
  run: string;
  command: string;
}

/** Params and results of the coderun methods (section 14.6). */
export interface CodeRunMethods {
  "coderun.start": {
    params: {
      workspace: string;
      title?: string;
      task: string;
      agents: { tool: RunAgentTool; model?: string; extra?: string }[];
      verify?: string;
      hold?: boolean;
      /**
       * The branch whose newest commit the copies begin at (`branch.at`, docs/inside.md section 8).
       * Absent: the folder as it is now.
       */
      base?: string;
      command: string;
    };
    result: CodeRun;
  };
  /** Whether a Run can start in the folder of the workspace: the check `coderun.start` begins with. */
  "coderun.ready": {
    params: { workspace: string };
    result: { ready: true } | { ready: false; refused: Coded };
  };
  "coderun.list": {
    /** With `run` that one is there too, however old it is. */
    params: { workspace: string; limit?: number; run?: string };
    result: { runs: CodeRun[] };
  };
  "coderun.show": { params: { run: string }; result: CodeRun };
  "coderun.events": {
    params: { run: string; after: number; limit?: number };
    result: { events: CodeRunEvent[]; last: number; more: boolean };
  };
  "coderun.preview": {
    params: { run: string; files?: string[] };
    /**
     * `rest` lists the files of the Run's result that `files` leaves out. `changed` names what the
     * person has in the folder at a path the Run writes, other than the base and git does not show:
     * a file, or with a slash at its end a folder that holds none. An approval is refused while there
     * is any, and one with `aside` moves such folders out of the way. Absent from an older host.
     */
    result: { files: CodeRunFileChange[]; digest: string; rest?: string[]; changed?: string[] };
  };
  "coderun.pause": { params: RunCommand; result: CodeRun };
  "coderun.resume": { params: RunCommand; result: CodeRun };
  "coderun.cancel": { params: RunCommand & { agent?: string }; result: CodeRun };
  /** Without `agent` the one that failed goes on, for a merged result the one that began first. */
  "coderun.retry": { params: RunCommand & { agent?: string }; result: CodeRun };
  "coderun.assign": {
    params: RunCommand & { agent: string; tool: RunAgentTool; model?: string };
    result: CodeRun;
  };
  "coderun.markDone": { params: RunCommand & { agent: string }; result: CodeRun };
  "coderun.resolve": {
    params: RunCommand & {
      path: string;
      choice: { agent: string } | "agent-merge" | "editor";
      agent?: string;
      /** For `agent-merge`: how the person wants the versions put together, in their own words. */
      words?: string;
    };
    result: CodeRun;
  };
  "coderun.setVerify": { params: RunCommand & { verify: string }; result: CodeRun };
  "coderun.approve": {
    /**
     * `aside`: a folder that stands where the result writes a file is moved to a free name beside it
     * first (docs/inside.md section 10), and nothing is deleted.
     */
    params: RunCommand & { digest: string; files?: string[]; aside?: boolean };
    /**
     * `rest` lists the files of the Run's result that were left out: they wait in `run.successor`.
     * `moved` names each folder that was moved aside, and where it is now.
     */
    result: {
      run: CodeRun;
      files: string[];
      episode: number;
      rest?: string[];
      moved?: { from: string; to: string }[];
    };
  };
  "coderun.reject": { params: RunCommand & { reason?: string }; result: CodeRun };
  "coderun.recheck": { params: RunCommand; result: CodeRun };
}

export type CodeRunMethod = keyof CodeRunMethods;
