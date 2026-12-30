// Which files were changed up to a moment, where, and by whom (SPEC.md 8.1). It is worked out from the
// lists of changes the host gives (`changes.list`): that of the folder of the project, and that of
// each work in copies, whose files are in the folder only after it was applied.
import type { AppEvent, ChangedPath } from "../../../shared/app.ts";
import type { ChangeEdit, ChangeFile } from "../../../shared/changes.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { FlowGraph } from "../../../shared/flow.ts";
import type { Who } from "../../kit/index.ts";
import { isCheck, type Timeline } from "../../pro/timeline/calc/index.ts";
import { OVER } from "../../pro/data/asked.ts";
import { folderOf, nameOf } from "../../pro/tree/paths.ts";
import type { SceneFeature } from "../../scene/types.ts";

/** One time a file was saved. */
export interface Edit {
  /** `AppEvent.id`. */
  event: number;
  at: number;
  /** Null for a program nobody knows the user of. */
  who: Who | null;
  /** How many lines it added and removed. */
  lines: number;
  /** What the file was after it (`journal.version`). */
  version: number | null;
}

/** A file in the folder of the project, or in the copy of one agent. */
export interface Place {
  /** Empty for the folder. */
  id: string;
  /** The work in copies and the letter of the agent in it; null for the folder. */
  run: string | null;
  letter: string | null;
  /** The agent whose copy it is; null for the folder. */
  owner: Who | null;
  /** Up to the moment, the newest first. */
  edits: readonly Edit[];
  /** Null at an earlier moment for a file of a copy that was changed again since: it is not kept. */
  counts: { added: number; removed: number } | null;
  status: ChangeFile["status"];
  /** Changes when the text does. */
  stamp: string;
}

export interface FileChange {
  path: string;
  /** Where it was changed, the place of the newest edit first. */
  places: readonly Place[];
  /** Who changed it, the last one first. */
  who: readonly Who[];
}

/** The files of a work in copies as the host lists them. */
export interface Copies {
  run: CodeRun;
  files: readonly ChangeFile[];
}

const TOOLS: readonly string[] = ["claude-code", "codex", "cursor"] satisfies Who[];
export const whoIs = (actor: string): Who | null =>
  TOOLS.includes(actor) ? (actor as Who) : actor === "person" ? "me" : null;

const editOf = ({ event, at, actor, added, removed, version }: ChangeEdit): Edit => ({
  ...{ event, at, who: whoIs(actor), lines: added + removed, version },
});
const each = <T>(all: readonly T[]): T[] => [...new Set(all)];
const newest = ({ edits }: Pick<Place, "edits">): number => edits[0]?.at ?? -Infinity;

/** The work whose copies were apart from the folder at a moment, null for now. */
export const apart = (runs: readonly CodeRun[], at: number | null): CodeRun[] =>
  runs.filter((run) => {
    if (at !== null && run.createdAt > at) return false;
    const over = OVER.has(run.state) || run.state === "cancelling";
    return !over || (at !== null && (run.applied?.at ?? run.updatedAt) > at);
  });

/** The agents whose work an applied result is: LEMON itself wrote it into the folder. */
const broughtBy = (runs: readonly CodeRun[], path: string): Who[] =>
  runs
    .filter(({ applied }) => applied?.files.includes(path))
    .flatMap(({ agents }) => agents)
    .filter(({ result }) => result?.changes.some((change) => change.path === path))
    .map(({ tool }) => tool);

/**
 * The tree is the copy of an agent of a work in copies: `<root>/worktrees/<run>/<letter>`
 * (docs/extension.md, the worktrees of a Run). The host lists what was changed there with the folder
 * too, as a file of another tree. It is a place by the list of its work, and none of the folder.
 */
const isCopy = (runs: readonly CodeRun[], tree: string | undefined): boolean =>
  !!tree && runs.some(({ id }) => `/${tree.replaceAll("\\", "/")}/`.includes(`/worktrees/${id}/`));

function inFolder(file: ChangeFile): Place {
  const { added, removed, status, base, head } = file;
  const edits = file.edits.map(editOf).sort((a, b) => b.at - a.at);
  return {
    ...{ id: "", run: null, letter: null, owner: null, edits, status },
    counts: { added, removed },
    stamp: JSON.stringify([base, head, edits[0]?.event, edits.length, added, removed]),
  };
}

function inCopies({ run, files }: Copies, at: number | null): [path: string, place: Place][] {
  return files.flatMap((file) =>
    (file.run?.parts ?? []).flatMap((part): [string, Place][] => {
      const agent = run.agents.find(({ letter }) => letter === part.agent);
      const alone = run.agents.filter(({ tool }) => tool === part.tool).length < 2;
      const own = file.edits
        .filter((edit) =>
          edit.agent === undefined ? alone && edit.actor === part.tool : edit.agent === part.agent,
        )
        .map(editOf)
        .sort((a, b) => b.at - a.at);
      const edits = own.filter((edit) => at === null || edit.at <= at);
      // Of a file that a command made there may be no edit. At an earlier moment nobody can say.
      if (at !== null && edits.length === 0) return [];
      const { added, removed, status } = part;
      const place: Place = {
        ...{ id: `${run.id}/${part.agent}`, run: run.id, letter: part.agent },
        ...{ owner: whoIs(agent?.tool ?? part.tool), edits, status },
        counts: edits.length === own.length ? { added, removed } : null,
        stamp: JSON.stringify([edits[0]?.event, own.length, added, removed]),
      };
      return [[file.path, place]];
    }),
  );
}

/**
 * The changed files by their paths. `folder` is the list of the folder up to the moment, `copies` those
 * of the work that was apart then, `at` the moment itself or null for now.
 */
export function changedFiles(
  folder: readonly ChangeFile[],
  copies: readonly Copies[],
  runs: readonly CodeRun[],
  at: number | null,
): FileChange[] {
  const all = new Map<string, Place[]>();
  const put = (path: string, place: Place) => all.set(path, [...(all.get(path) ?? []), place]);
  for (const file of folder)
    if (!file.reverted && !isCopy(runs, file.tree)) put(file.path, inFolder(file));
  for (const one of copies) for (const [path, place] of inCopies(one, at)) put(path, place);
  return [...all]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, places]) => {
      const sorted = places.toSorted((a, b) => newest(b) - newest(a) || (a.id < b.id ? -1 : 1));
      const who = sorted
        .flatMap(({ edits, owner }) => [...edits, { at: -Infinity, who: owner }])
        .sort((a, b) => b.at - a.at || 0)
        .flatMap((edit) => (edit.who === null ? [] : [edit.who]));
      return { path, places: sorted, who: each(who.length > 0 ? who : broughtBy(runs, path)) };
    });
}

/** The counts of a file that was changed in one place. Of two versions neither is the file. */
export const countsOf = ({ places }: FileChange): Place["counts"] =>
  places.length === 1 ? places[0]!.counts : null;

// ---- the files of the steps --------------------------------------------------------------------

/** What an edit was made for, by its event. */
export type Purpose = (event: number) => { step: string | null } | null | undefined;

/** How much of a file is another one than before, in the place that changed most. */
const sizeOf = ({ places }: FileChange): number =>
  Math.max(
    ...places.map(({ counts, edits }) =>
      counts ? counts.added + counts.removed : edits.reduce((sum, { lines }) => sum + lines, 0),
    ),
  );

/** The files the edits of some steps changed, the one with the most changed lines first. */
export function filesFor(
  files: readonly FileChange[],
  steps: ReadonlySet<string>,
  purpose: Purpose,
): string[] {
  return files
    .filter(({ places }) =>
      places.some(({ edits }) => edits.some(({ event }) => steps.has(purpose(event)?.step ?? ""))),
    )
    .toSorted((a, b) => sizeOf(b) - sizeOf(a))
    .map(({ path }) => path);
}

const TEST =
  /(?:^|\/)(?:tests?|__tests__|specs?|bench(?:es|marks?)?)\/|[._-](?:test|spec|bench)\.\w+$/;
/** A document or a list of settings: nobody reads it as code. */
export const isDocument = (path: string): boolean =>
  /\.(?:md|mdx|txt|rst|adoc|json|ya?ml|toml|lock)$/i.test(path);

/** How many files stand open over the code. */
const TABS = 5;

export interface Opened {
  /** The file on screen, null while there is none to show. */
  file: string | null;
  tabs: readonly string[];
}

/**
 * The open files: of each feature the one that changed most, tests only when nothing else did, and
 * documents last. On screen is the one the person chose, at an earlier moment the one that was saved
 * last, else the first. `rest` is what is shown when nothing was changed yet.
 */
export function opened(
  features: readonly Pick<SceneFeature, "steps">[],
  files: readonly FileChange[],
  purpose: Purpose,
  { chosen, past, rest }: { chosen: string | null; past: boolean; rest: string | null },
): Opened {
  const most = features.flatMap(({ steps }) => {
    const own = filesFor(files, new Set(steps), purpose);
    return own.find((path) => !TEST.test(path)) ?? own[0] ?? [];
  });
  // Work on no step of the plan, or without one.
  const all = most.length > 0 ? each(most) : files.map(({ path }) => path).slice(0, TABS);
  const tabs = all.toSorted((a, b) => Number(isDocument(a)) - Number(isDocument(b))).slice(0, TABS);
  const file = chosen ?? (past ? lastSaved(files) : null) ?? tabs[0] ?? rest;
  if (file === null) return { file, tabs };
  const others = tabs.filter((path) => path !== file);
  const isThere = others.length < tabs.length;
  return { file, tabs: isThere && !past ? tabs : [file, ...others].slice(0, TABS) };
}

/** The file with the newest edit. */
export function lastSaved(files: readonly FileChange[]): string | null {
  const [last] = files.toSorted(
    (a, b) => newest(b.places[0] ?? { edits: [] }) - newest(a.places[0] ?? { edits: [] }),
  );
  return last?.path ?? null;
}

/** The last file an agent read up to a moment. */
export const lastRead = (events: readonly AppEvent[], at: number | null): string | null =>
  events
    .findLast((event) => event.kind === "read" && event.files.length > 0 && isUpTo(event.at, at))
    ?.files.at(-1) ?? null;

/** The file most others use: what a project nobody changed anything in is about. */
export function mostUsed({ nodes, edges }: Pick<FlowGraph, "nodes" | "edges">): string | null {
  const uses = new Map<string, number>();
  for (const { to } of edges) uses.set(to, (uses.get(to) ?? 0) + 1);
  const count = ({ id }: { id: string }) => uses.get(id) ?? 0;
  const files = nodes.filter((node) => node.level === "file" && count(node) > 0);
  return files.toSorted((a, b) => count(b) - count(a))[0]?.path ?? null;
}

const isUpTo = (time: number, at: number | null): boolean => at === null || time <= at;

// ---- a check that failed -----------------------------------------------------------------------

/** The last thing a conversation did, up to a moment, when that is a check that failed. */
export function failedCheck(
  { events }: Pick<Timeline, "events">,
  call: string | null,
  at: number | null,
): AppEvent | null {
  if (call === null) return null;
  const last = events
    .filter(
      (event) =>
        event.call === call &&
        event.until !== null &&
        isUpTo(event.until, at) &&
        (isCheck(event) || (event.kind === "edit" && event.ok !== false)),
    )
    .reduce<AppEvent | null>((a, b) => (a !== null && a.until! > b.until! ? a : b), null);
  return last?.kind === "check" && last.ok === false ? last : null;
}

/** The newest check that ended, up to a moment. */
export const lastCheck = (events: readonly AppEvent[], at: number | null): AppEvent | null =>
  events
    .filter(
      (event) =>
        isCheck(event) && event.ok !== null && event.until !== null && isUpTo(event.until, at),
    )
    .reduce<AppEvent | null>((a, b) => (a !== null && a.until! > b.until! ? a : b), null);

// ---- the folders -------------------------------------------------------------------------------

export interface Folder {
  /** Empty for the top. */
  path: string;
  files: readonly { path: string; name: string }[];
}

const { compare } = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** The files by the folder they are in; those at the top stand last. */
export function foldersOf(paths: readonly string[]): Folder[] {
  const all = new Map<string, string[]>();
  for (const path of paths) {
    const folder = folderOf(path);
    all.set(folder, [...(all.get(folder) ?? []), path]);
  }
  return [...all]
    .sort(([a], [b]) => Number(a === "") - Number(b === "") || compare(a, b))
    .map(([path, files]) => ({
      path,
      files: files.map((file) => ({ path: file, name: nameOf(file) })).sort(byName),
    }));
}
const byName = (a: { name: string }, b: { name: string }) => compare(a.name, b.name);

/** Files that came to the folder after a moment, and those that are gone since: both not as now. */
export function otherwise(
  events: readonly AppEvent[],
  isCopy: (event: AppEvent) => boolean,
  at: number,
): { notYet: ReadonlyMap<string, number>; gone: string[] } {
  const notYet = new Map<string, number>();
  const gone = new Set<string>();
  const seen = new Set<string>();
  for (const event of events) {
    if ((event.until ?? event.at) <= at || isCopy(event)) continue;
    // Only what became of a file first says whether it was there at the moment.
    for (const path of event.created) if (!seen.has(path)) notYet.set(path, event.at);
    for (const path of event.deleted) if (!seen.has(path)) gone.add(path);
    for (const path of [...event.created, ...event.deleted, ...event.files]) seen.add(path);
  }
  return { notYet, gone: [...gone] };
}

/** The changed files as the list of all files takes them (ui/pro/tree/rows.ts). */
export const asChanged = (files: readonly FileChange[]): ChangedPath[] =>
  files.flatMap(({ path, places }) => {
    const [place] = places;
    return place
      ? [{ path, status: place.status, ...(place.counts ?? { added: 0, removed: 0 }) }]
      : [];
  });
