// Wire types of Changes and revert (docs/extension.md sections 13 and 22). Field names are those of
// the Rust structs of host/src/changes and host/src/revert. Coordinator-owned: change only together
// with the contract.
import type { FileKinds } from "./coderun.ts";
import type { Actor, Coded, Confidence, VerificationState } from "./journal.ts";
import type { Provenance, StepKind } from "./session.ts";

export type ChangeScope =
  | { episode: number }
  | { session: number }
  | { run: string }
  | { since: number; until?: number }
  | TaskScope
  | { paths: string[] }
  | { node: string };

/**
 * One task of the app: a step of the plan, an instruction, a conversation or the person's own edits
 * (`ChangeSet.task` of shared/app.ts), as far as it changed something since `since`.
 */
export type TaskScope = { task: string; since: number; until?: number };

/**
 * How many files one `files` target names at most (host/src/revert/target.rs, `MAX_FILES`). A whole
 * episode, session or Run has no such limit.
 */
export const MAX_REVERT_FILES = 5000;

/** The scopes that show the work of several sessions at once. */
export type WideScope =
  { since: number; until?: number } | TaskScope | { paths: string[] } | { node: string };

/**
 * A file target names one scope: an episode, a session, a Run, or in `scope` what Changes shows of
 * several sessions, with its filter `who` (section 13.5). An older host refuses a target with
 * `scope`: it never reads it as less.
 */
export type RevertTarget =
  | { kind: "edit"; event: number }
  | {
      kind: "file" | "hunks";
      episode?: number;
      session?: number;
      run?: string;
      scope?: WideScope;
      who?: string;
      path: string;
      tree: string;
    }
  | {
      kind: "files";
      episode?: number;
      session?: number;
      run?: string;
      scope?: WideScope;
      who?: string;
      paths: string[];
      tree: string;
    }
  /** Files of several checkouts, each with its own tree. */
  | {
      kind: "files";
      episode?: number;
      session?: number;
      run?: string;
      scope?: WideScope;
      who?: string;
      files: { path: string; tree: string }[];
    }
  | { kind: "episode"; episode: number }
  | { kind: "session"; session: number }
  | { kind: "run"; run: string };

export interface ChangeEdit {
  event: number;
  at: number;
  actor: Actor;
  tool: string;
  session: number;
  episode: number | null;
  number: number | null;
  /** `textCode` is LEMON's own sentence; null for the agent's words, absent from an older host. */
  step: {
    id: number;
    kind: StepKind;
    text: string;
    textCode?: Coded | null;
    provenance: Provenance;
  } | null;
  instruction: string | null;
  /** When the instruction was given; null without one, absent from an older host. */
  asked?: number | null;
  via: number | null;
  confidence: Confidence | null;
  added: number;
  removed: number;
  version: number | null;
  /** `true`, or why `Revert this edit` would change nothing or cannot run (section 13.6). */
  revertable: true | Coded;
  /** The revert that took the edit back, while it is taken back. Absent from an older host. */
  reverted?: Reverted;
  /**
   * `changes.file` only: what this edit alone changed, null when its text is not stored. Absent from
   * an older host.
   */
  diff?: EditDiff | null;
  /** In a Run's scope the letter of the agent whose worktree the edit was made in. */
  agent?: string;
}

/** A revert that took a change back (section 13.6): its `revert` event and when. It is the person's. */
export interface Reverted {
  event: number;
  at: number;
}

/** One agent's version of a file of a Run (section 13.1). */
export interface RunFilePart extends FileKinds {
  /** The agent's letter, which names its worktree. */
  agent: string;
  tool: string;
  status: "added" | "modified" | "deleted";
  added: number;
  removed: number;
  /**
   * How much of it the Run's result holds: `whole`, `merged` (its changes beside those of others),
   * `part` (its changes without the lines of a conflict another version won), `none`, or `pending`
   * before the merge.
   */
  taken: "whole" | "merged" | "part" | "none" | "pending";
  /** The agent's text of the file, null for a binary file and one above 2 MiB; `changes.file` alone gives it. */
  headText?: string | null;
}

/** Whose version of a file the Run's result holds, and what each agent did in it (section 13.1). */
export interface RunFileOf extends FileKinds {
  /** Whether the Run has a merged result; without one every part is `pending`. */
  merged: boolean;
  /** The letter of the agent whose version the result holds, null when the Run merged several. */
  by: string | null;
  parts: RunFilePart[];
}

/** The changed lines of one edit with two lines around them; `more` lines are not sent. */
export interface EditDiff {
  hunks: {
    start: number;
    end: number;
    lines: { type: "ctx" | "add" | "del"; line: number; text: string }[];
  }[];
  more: number;
}

/** A check that passed after a file's last edit; the counts are null when its output has none. */
export interface PassedCheck {
  command: string;
  passed: number | null;
  total: number | null;
}

/** What `changes.file` answers: the file with its texts, its edits' diffs and its passed checks. */
export type ChangeFileDetail = ChangeFile & {
  baseText: string | null;
  headText: string | null;
  /** Empty unless the file's checks passed (section 7.4). Absent from an older host. */
  checks?: PassedCheck[];
};

export interface ChangeFile extends FileKinds {
  path: string;
  tree: string;
  status: "added" | "modified" | "deleted" | "renamed";
  added: number;
  removed: number;
  base: number | null;
  head: number | null;
  edits: ChangeEdit[];
  verification: { then: VerificationState; now: VerificationState; text: Coded };
  confidence: Confidence;
  revertable: true | Coded;
  /** `base` is HEAD's text by an assumption: no listing of the tree came before the command. */
  assumedHead?: true;
  /** The revert that took back what was left of the scope's changes of the file. */
  reverted?: Reverted;
  /** Only in a Run's scope, one row for each file. */
  run?: RunFileOf;
}

/** A group of the Changes list: an episode of a session scope, or `Not from this session` (section 13.1). */
export interface ChangeGroup {
  title: Coded;
  files: string[];
}

export interface ChangeTotals {
  /** The files with something of the scope's changes in them, and the lines of these. */
  files: number;
  added: number;
  removed: number;
  /** The files a revert took all of it back in. Absent from an older host. */
  reverted?: number;
}

export interface RevertAbout {
  /** The distinct actors of the covered edits, in the order of their first edit. */
  actors: string[];
  /** The time of the newest covered edit; null when none has one. */
  at: number | null;
  /** The name of the workspace folder. */
  workspace: string;
  /**
   * The branch the files are on; for a Run the one it was applied to. Null when HEAD was detached or
   * unknown, and for files of several checkouts.
   */
  branch: string | null;
}

export interface RevertPreview {
  id: string;
  digest: string;
  target: RevertTarget;
  title: Coded;
  /** Who made the changes the revert undoes, when and where; absent from a host that does not say. */
  about?: RevertAbout;
  ok: boolean;
  refusal: Coded | null;
  /** The running sessions the apply pauses; `session` is the first. An older host names only it. */
  pause: { session: number; sessions?: number[] } | null;
  files: {
    path: string;
    tree: string;
    action: "delete" | "restore" | "recreate" | "refused";
    why: Coded;
    current: { sha256: string | null; text: string | null };
    result: { text: string | null } | null;
    /** The texts are left out because the answer would be too large; the revert covers the file. */
    cut?: true;
    /** The agents that made the file of an applied Run, with the step each did it in. */
    by?: { actor: string; step: string | null }[];
    conflict: null | {
      reason: Coded;
      left: { label: Coded; lines: string[]; start: number };
      /** `actor` made the change on this side; empty when unknown, absent from an older host. */
      right: { label: Coded; lines: string[]; start: number; actor?: string };
    };
  }[];
  also: { kind: "retire" | "note"; decision?: number; text: Coded; checked?: boolean }[];
  /**
   * The files that git holds staged with other content than the revert leaves, by their names below
   * the workspace root (section 13.5). LEMON leaves the index alone. Absent from an older host.
   */
  staged?: string[];
  ways: { target: RevertTarget | null; label: Coded; effect: Coded }[];
}

/** Params and results of the changes and revert methods (section 22.1). */
export interface ChangesMethods {
  "changes.list": {
    params: { workspace: string; scope: ChangeScope; who?: string; checks?: string };
    result: { files: ChangeFile[]; groups: ChangeGroup[]; totals: ChangeTotals };
  };
  "changes.file": {
    params: { workspace: string; scope: ChangeScope; who?: string; path: string };
    result: ChangeFileDetail;
  };
  "revert.preview": {
    params: { workspace: string; target: RevertTarget };
    result: RevertPreview;
  };
  "revert.apply": {
    params: {
      workspace: string;
      preview: string;
      digest: string;
      retire: number[];
      change: string;
    };
    result: {
      revert: string;
      files: string[];
      session: number;
      episode: number;
      /** The number of that episode, `#n` of every page (section 3.1); absent from an older host. */
      number?: number;
      /** The files the revert left as they were (section 13.5); absent when there are none. */
      partial?: string[];
      /** As `RevertPreview.staged`, of the files it wrote; absent when there are none. */
      staged?: string[];
      /**
       * What it did to the plan (docs/desktop.md section 8.3): the steps it set back, by their IDs, and
       * the percentage before and after, or why the plan stayed as it was. Absent when nothing of the
       * plan was to change, and from an older host.
       */
      plan?: { id: string; steps: string[]; before: number; after: number } | { problem: Coded };
    };
  };
}

export type ChangesMethod = keyof ChangesMethods;
