// Which files have a sheet on the level Code, and what is known of their lines (docs/desktop.md
// section 12.3).
import { useMemo } from "react";
import type { AppEvent, ChangeSet } from "../../../shared/app.ts";
import type { ChangeScope } from "../../../shared/changes.ts";
import type { DiffHunk } from "../../model/diff.ts";
import { useData } from "../../state/data.ts";
import { useChanges, useDay, useRecorded, useUses } from "../data/index.ts";
import type { SheetFile } from "./calc/code.ts";
import { touchedUses } from "./calc/reach.ts";
import type { Marks, Use } from "./calc/types.ts";
import { askedLines, blankLines, linesKey, useLines, type Lines } from "./lines.ts";
import type { LastChange, Wanted } from "./Sheets.tsx";

/** Who changed each file last, by the newest set of changes that was not taken back. */
export function lastChanges(sets: readonly ChangeSet[]): Map<string, LastChange> {
  const out = new Map<string, LastChange>();
  const standing = sets.filter(({ reverted }) => !reverted).sort((a, b) => b.at - a.at);
  for (const { files, agents, at } of standing)
    for (const { path } of files) if (!out.has(path)) out.set(path, { who: agents, at });
  return out;
}

const CHANGING: ReadonlySet<AppEvent["kind"]> = new Set(["edit", "merge", "undo", "run"]);

/** The newest event that may have changed each file, by its number. */
function newestOf(events: readonly AppEvent[], paths: ReadonlySet<string>): Map<string, number> {
  const out = new Map<string, number>();
  for (const event of events)
    if (CHANGING.has(event.kind))
      for (const path of event.files) if (paths.has(path)) out.set(path, event.id);
  return out;
}

export interface SheetsOf {
  files: readonly SheetFile[];
  uses: readonly Use[];
  scope: ChangeScope;
  wanted: ReadonlyMap<string, Wanted>;
  linesOf: (path: string) => "ready" | "blank" | "failed";
  lastOf: ReadonlyMap<string, LastChange>;
  /** Who calls whom is known. */
  isLinked: boolean;
}

const NO_PATHS: readonly string[] = [];
const NO_LINES: readonly DiffHunk[] = [];

/** `isShown`: the level is on screen. Only then the calls are asked for. */
export function useSheets(
  project: string,
  marks: Marks,
  at: number | null,
  isShown: boolean,
): SheetsOf {
  const changes = useChanges();
  const events = useRecorded(({ model }) => model.events);
  const requests = useData((data) => data.requests);
  const lines = useLines();
  const { since, until, files: changed, sets } = changes;
  const scope = useDay();
  const asked = useMemo(
    () => askedLines(at === null ? requests.filter((request) => request.project === project) : []),
    [requests, project, at],
  );
  const wanted = useMemo(() => {
    const paths = new Set(changed.map(({ path }) => path));
    const newest = newestOf(events, paths);
    return new Map(
      changed.map(({ path }): [string, Wanted] => [
        path,
        {
          key: linesKey(project, { since, until }, path),
          path,
          changed: newest.get(path) ?? 0,
        },
      ]),
    );
  }, [changed, events, project, since, until]);
  const known = useMemo(() => {
    const out = new Map<string, Lines>();
    for (const [path, { key }] of wanted) {
      const read = lines.get(key);
      if (read !== undefined) out.set(path, read);
    }
    for (const [path, hunks] of asked) if (!wanted.has(path)) out.set(path, hunks);
    return out;
  }, [wanted, lines, asked]);

  const files = useMemo((): SheetFile[] => {
    const own = changed.map((change): SheetFile => {
      const read = known.get(change.path);
      return {
        path: change.path,
        hunks: read === undefined ? blankLines(change) : read === "failed" ? NO_LINES : read,
        change,
        mark: marks.get(change.path) ?? null,
      };
    });
    const next = [...asked].filter(([path]) => !wanted.has(path));
    return [
      ...own,
      ...next.map(([path, hunks]): SheetFile => ({
        path,
        hunks,
        change: countOf(hunks),
        mark: marks.get(path) ?? null,
      })),
    ];
  }, [changed, known, asked, wanted, marks]);

  const paths = useMemo(
    () => (isShown ? files.map(({ path }) => path).sort() : NO_PATHS),
    [files, isShown],
  );
  const { data, state } = useUses(paths, scope);
  const uses = useMemo(() => {
    const shown = new Set(paths);
    return data ? touchedUses(data.uses, shown, shown) : [];
  }, [data, paths]);
  const lastOf = useMemo(() => lastChanges(sets), [sets]);
  return useMemo(
    () => ({
      ...{ files, uses, scope, wanted, lastOf },
      linesOf: (path) => {
        const read = known.get(path);
        return read === undefined ? "blank" : read === "failed" ? "failed" : "ready";
      },
      isLinked: isShown && state !== "loading",
    }),
    [files, uses, scope, wanted, lastOf, known, isShown, state],
  );
}

function countOf(hunks: readonly DiffHunk[]): SheetFile["change"] {
  const all = hunks.flatMap(({ lines }) => lines);
  const of = (type: string) => all.filter((line) => line.type === type).length;
  return { status: "modified", added: of("add"), removed: of("del") };
}
