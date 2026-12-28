// What the changes of a day are shown with (docs/desktop.md sections 12.7 and 12.8): which set is on
// screen, what to ask for its lines, why a file was changed, what an undo takes back, and what was
// checked and assumed.
import type { AppEvent, Call, ChangeSet } from "../../../shared/app.ts";
import {
  MAX_REVERT_FILES,
  type ChangeFile,
  type ChangeFileDetail,
  type ChangeScope,
  type RevertTarget,
  type TaskScope,
} from "../../../shared/changes.ts";
import type { FileKinds } from "../../../shared/coderun.ts";
import type { Coded, Decision, Tool } from "../../../shared/journal.ts";
import type { Selected } from "../state.ts";
import { OWN, isCheck, trackKeyOf, type Timeline } from "../timeline/calc/index.ts";

// ---- the set on screen -----------------------------------------------------------------------

/** What is shown: the changes of a task, those of a Run, or one copy of a Run. */
export interface Shown {
  task: string;
  run: string | null;
  /** Only the copy of this agent. */
  letter: string | null;
  /** Null for a copy, and for a task that changed nothing. */
  set: ChangeSet | null;
}

/** `all`, `own` for the person's own edits, or an agent. */
export type Who = "all" | typeof OWN | Tool;

export const isBy = (who: Who, { task, agents }: ChangeSet): boolean =>
  who === "all" || (who === OWN ? task === OWN : agents.includes(who));

export const keyOf = ({ task, run }: Pick<ChangeSet, "task" | "run">): string =>
  `${task} ${run ?? ""}`;

/** The set the person chose, else the newest one. Null without any. */
export function shownOf(selected: Selected | null, sets: readonly ChangeSet[]): Shown | null {
  if (selected?.kind === "task") {
    const { key: task, run = null, letter = null } = selected;
    if (letter !== null) return { task, run, letter, set: null };
    // The result of a Run is one set, also when it was asked for from one of several steps.
    const own = sets.filter((set) => (run === null ? set.task === task : set.run === run));
    // A track without `run` in the choice may still have only the result of one.
    const set = own.find((one) => one.run === run) ?? own[0] ?? null;
    return { task: set?.task ?? task, run: set?.run ?? run, letter, set };
  }
  const [set] = sets;
  return set ? { task: set.task, run: set.run, letter: null, set } : null;
}

/** The day on screen, as `useChanges` has it. */
export interface Span {
  since: number;
  until: number | null;
}

/** The scope of the lines of a set, which is also that of its undo (12.7). */
export function scopeOf({ task, run }: Pick<Shown, "task" | "run">, { since, until }: Span) {
  if (run !== null) return { run };
  return { task, since, ...(until !== null && { until }) } satisfies TaskScope;
}

// ---- a file of a set -------------------------------------------------------------------------

const ENDS = /[.!?。](?=["')\]]*\s+[\p{Lu}\p{Lo}\p{N}"'(])|\n/u;

/** The first sentence of what an agent wrote, without its full stop. */
export function firstSentence(text: string): string {
  const all = text.trim();
  const end = ENDS.exec(all);
  return (end ? all.slice(0, end.index + (end[0] === "\n" ? 0 : 1)) : all)
    .trim()
    .replace(/(?<!\.)\.$/, "");
}

/** Why the file was changed, in the words of the agent that did it last. LEMON's own are none. */
export function whyOf({ edits }: Pick<ChangeFile, "edits">): string | null {
  const step = edits.find(({ step }) => step && !step.textCode && step.text.trim() !== "")?.step;
  return step ? firstSentence(step.text) : null;
}

/** A file as one heading and one piece of the view shows it. */
export interface Entry {
  id: string;
  path: string;
  /** Whose version it is, where that is not said by the set. */
  agents: Tool[];
  added: number;
  removed: number;
  why: string | null;
  status: ChangeFile["status"];
  kinds: FileKinds;
  /** `changes.file` with this path in this scope has its texts. */
  scope: ChangeScope;
  /** Whose copy has the text after the change; null for the text of the scope itself. */
  letter: string | null;
  /** Changes when the texts do. */
  version: string;
  /** `changes.file` says the same tree in its undo. */
  tree: string;
  /** Null until it is known. */
  revertable: true | Coded | null;
  reverted: number | null;
}

const isTool = (word: string): word is Tool =>
  word === "claude-code" || word === "codex" || word === "cursor";

export function entryOf(file: ChangeFile, scope: ChangeScope): Entry {
  const { path, tree, status, added, removed, edits, base, head, kind, was } = file;
  const newest = edits[0];
  return {
    ...{ id: path, path, tree, status, added, removed, scope, letter: null, agents: [] },
    kinds: { kind, was },
    why: whyOf(file),
    version: JSON.stringify([scope, base, head, newest?.event, edits.length, added, removed]),
    revertable: file.revertable,
    reverted: file.reverted?.at ?? null,
  };
}

/** When a file was changed last; nothing known of it comes first. */
const newestOf = ({ edits }: ChangeFile) => edits[0]?.at ?? Infinity;

/**
 * The files of a set, the one that was changed last first. Of a Run that is not merged yet each
 * copy has its own version, and with `letter` only those of one copy are shown.
 */
export function entriesOf(
  files: readonly ChangeFile[],
  scope: ChangeScope,
  letter: string | null,
): Entry[] {
  return [...files]
    .sort((a, b) => newestOf(b) - newestOf(a) || 0)
    .flatMap((file): Entry[] => {
      const entry = entryOf(file, scope);
      const { run } = file;
      if (!run || (letter === null && run.merged)) return [entry];
      const parts = run.parts.filter(({ agent }) => letter === null || agent === letter);
      return parts.map((part) => ({
        ...entry,
        id: letter === null ? `${file.path} ${part.agent}` : file.path,
        letter: part.agent,
        agents: letter === null && isTool(part.tool) ? [part.tool] : [],
        ...{ status: part.status, added: part.added, removed: part.removed },
        kinds: { kind: part.kind, was: part.was },
        version: `${entry.version} ${part.added} ${part.removed}`,
      }));
    });
}

/** What became of a file besides its lines, by the names of the texts that say it. */
export type What =
  "added" | "deleted" | "renamed" | "link" | "noLink" | "submodule" | "program" | "noProgram";

export function whatOf({ status, kinds }: Pick<Entry, "status" | "kinds">): What[] {
  const { kind, was } = kinds;
  const what: What[] = status === "modified" ? [] : [status];
  if (kind === "link" || kind === "submodule") what.push(kind);
  else if (kind === "program" && was) what.push("program");
  else if (kind === "file" && was === "program") what.push("noProgram");
  if (was === "link" && kind && kind !== "link") what.push("noLink");
  return what;
}

/** Both texts of a file, or why there are none to compare. */
export type Texts =
  { before: string; after: string } | { missing: "noText" | "noBefore" | "pending" | "empty" };

export function textsOf(
  { status, letter }: Pick<Entry, "status" | "letter">,
  detail: ChangeFileDetail,
): Texts {
  const { baseText } = detail;
  const part = detail.run?.parts.find(({ agent }) => agent === letter);
  const text = letter === null ? detail.headText : (part?.headText ?? null);
  const before = status === "added" ? (baseText ?? "") : baseText;
  // A deleted file is the empty text, however the host writes that.
  const after = status === "deleted" ? (text ?? "") : text;
  if (after === null)
    return { missing: detail.run && !detail.run.merged && letter === null ? "pending" : "noText" };
  if (before === null) return { missing: status === "deleted" ? "noText" : "noBefore" };
  if (before === "" && after === "") return { missing: "empty" };
  return { before, after };
}

// ---- undo ------------------------------------------------------------------------------------

/** What an undo of one file takes back; null for a file nothing can be taken back of. */
export function undoOf({ path, tree, scope, revertable }: Entry): RevertTarget | null {
  if (revertable !== true) return null;
  return "run" in scope
    ? { kind: "file", run: scope.run, path, tree }
    : { kind: "file", scope: scope as TaskScope, path, tree };
}

/** What an undo of the whole set takes back; null when there is nothing, or too much for one. */
export function undoAllOf(files: readonly ChangeFile[], scope: ChangeScope): RevertTarget | null {
  const own = files.filter(({ revertable }) => revertable === true);
  const [first] = own;
  if (!first) return null;
  if ("run" in scope) return { kind: "run", run: scope.run };
  if (own.length > MAX_REVERT_FILES) return null;
  const target = { kind: "files", scope: scope as TaskScope } as const;
  return own.every(({ tree }) => tree === first.tree)
    ? { ...target, paths: own.map(({ path }) => path), tree: first.tree }
    : { ...target, files: own.map(({ path, tree }) => ({ path, tree })) };
}

// ---- what a set is about ---------------------------------------------------------------------

/**
 * What `Checks` says of a set: the newest check that began after its last change. One that is not told
 * how it ended counts only when no other one is.
 */
export interface Checked {
  /** Null when nobody told. */
  ok: boolean | null;
  at: number;
  tests: { passed: number; total: number } | null;
}

/** An agent's checks in its own copy say nothing of the project (12.11). */
const isInProject = ({ call }: AppEvent, calls: readonly Call[]) =>
  call === null || (calls.find(({ id }) => id === call)?.run ?? null) === null;

export function checkedAfter({ events, calls }: Timeline, at: number): Checked | null {
  const ended = events.filter(
    (event) =>
      isCheck(event) && event.until !== null && event.at >= at && isInProject(event, calls),
  );
  const last = ended.findLast(({ ok }) => ok !== null) ?? ended.at(-1);
  return last ? { ok: last.ok, at: last.until!, tests: last.tests } : null;
}

/**
 * What the agents of a task assumed while they worked on it. The event of a decision says which
 * task it belongs to; where it is not known, its agent and the time of the task do.
 */
export function assumedIn(
  decisions: readonly Decision[],
  { events, plan }: Pick<Timeline, "events" | "plan">,
  task: { key: string; agents: readonly Tool[]; first: number; last: number },
): Decision[] {
  const steps = new Set(plan?.steps.map(({ id }) => id));
  const told = events.filter(({ kind }) => kind === "decision");
  return decisions.filter(({ status, actor, created, event }) => {
    if (status !== "assumption" && status !== "confirmed") return false;
    if (!isTool(actor) || !task.agents.includes(actor)) return false;
    const own =
      told.find(({ id }) => id === event) ??
      told.find((one) => one.at === created && one.actor === actor);
    const key = own ? trackKeyOf(own, steps) : null;
    return key === null ? created >= task.first && created <= task.last : key === task.key;
  });
}

/** The days on which something was changed, the newest first. `day`: the beginning of the day of. */
export const daysOf = (times: readonly number[], day: (at: number) => number): number[] =>
  [...new Set(times.map((at) => day(at)))].sort((a, b) => b - a);
