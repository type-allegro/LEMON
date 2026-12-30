// The sets of changes that the paired computers with the repository on screen have, for the same span of
// time as those of this computer (docs/canvas-timeline.md section 15.3). Each is as its host tells it,
// with the folder it is in beside it.
import { useMemo, useRef } from "react";
import type { AppEvent, Call, ChangeSet } from "../../../shared/app.ts";
import type { Params } from "../../../shared/host.ts";
import type { Problem } from "../../bridge.ts";
import { t } from "../../l10n/index.ts";
import { nameFrom, taskName } from "../../pro/data/names.ts";
import { changes } from "../../pro/data/recorded.ts";
import { byTime } from "../../pro/timeline/calc/events.ts";
import { taskOf, trackKeyOf, type Timeline as Model } from "../../pro/timeline/calc/index.ts";
import { keyOf, useFar, type FarComputer, type Place } from "../../state/far.ts";
import { isAway } from "../../where/index.ts";
import { useAt, useEachAt, useFolder, type FolderThere } from "./folder.ts";
import { isOwn, lastChange, type DaySet } from "./sets.ts";

// ---- what is asked -----------------------------------------------------------------------------

/** The newest of these say when something was changed there, and what was checked. */
const KINDS: AppEvent["kind"][] = ["edit", "merge", "undo", "commit", "check"];
const EVENTS = 1000;
const eventsOf = (project: string): Params<"app.events"> => ({
  project,
  kinds: KINDS,
  limit: EVENTS,
});

/** The projects of the paired computers that are the repository on screen. */
export function useFolders(project: string | null): readonly FolderThere[] {
  const projects = useFar((far) => far.projects);
  return useMemo(
    () =>
      project === null
        ? []
        : projects.filter(({ here }) => here === project).map(({ key, place }) => ({ key, place })),
    [projects, project],
  );
}

/** A folder there whose sets could not be read. */
export interface Missing {
  folder: FolderThere;
  problem: Problem;
  again: () => void;
}

export interface SetsThere {
  sets: readonly DaySet[];
  missing: readonly Missing[];
}

/** Those of the day that begins at `since`, for an earlier moment `at` up to its last change there. */
export function useSetsThere(project: string | null, since: number, at: number | null): SetsThere {
  const folders = useFolders(project);
  const computers = useFar((far) => far.computers);
  const all = folders.map((folder) => ({
    ...{ key: folder.key, changed: computers[folder.place.computer]?.seq ?? 0 },
    isThere: !isAway(folder.place),
  }));
  // The events here say nothing of the folder there. The line that runs passes many moments and few
  // changes, so its sets are asked for up to the last of these and not for each moment.
  const events = useEachAt(
    "app.events",
    all.map(({ key, ...one }) => ({ ...one, params: at === null ? null : eventsOf(key) })),
  );
  const untils = events.map(({ data }): number | null | undefined => {
    if (at === null) return null;
    if (!data) return undefined;
    const until = lastChange(data.events, changes, since, at);
    // Older events than the newest were not read: then only the moment itself is sure.
    const isOlder = until === null && data.more && (data.events[0]?.at ?? Infinity) > since;
    return isOlder ? at : (until ?? -Infinity);
  });
  const told = useEachAt(
    "app.changes",
    all.map(({ key, ...one }, i) => {
      const until = untils[i];
      // Nothing was changed there on that day by then, or it is not known yet.
      const isAsked = until !== undefined && until !== -Infinity;
      const params = { project: key, since, ...(typeof until === "number" && { until }) };
      return { ...one, params: isAsked ? params : null };
    }),
  );

  /** The last answers of each folder. They stay while the next ones are on their way. */
  const kept = useRef(new Map<string, { since: number; sets: readonly DaySet[] }>());
  const spans = JSON.stringify(untils.map((until) => (until === -Infinity ? "none" : until)));
  return useMemo(() => {
    const spanOf = JSON.parse(spans) as (number | "none" | null)[];
    const sets: DaySet[] = [];
    const missing: Missing[] = [];
    folders.forEach((folder, i) => {
      const until = spanOf[i] ?? null;
      const answer = until === "none" ? { sets: [] as ChangeSet[] } : told[i]?.data;
      const failed = [events[i], told[i]].find((one) => one?.problem);
      const { key, place } = folder;
      if (answer && until !== "none") {
        const far = { key, place, until };
        kept.current.set(key, { since, sets: answer.sets.map((set) => ({ ...set, far })) });
      } else if (answer || failed) kept.current.delete(key);
      const last = kept.current.get(key);
      // The label says since when its computer is away.
      if (last?.since === since) sets.push(...last.sets.map((set) => withPlace(set, place)));
      if (!answer && failed)
        missing.push({ folder, problem: failed.problem!, again: failed.again });
    });
    return { sets, missing };
  }, [folders, told, events, spans, since]);
}

const withPlace = (set: DaySet, place: Place): DaySet =>
  set.far && set.far.place !== place ? { ...set, far: { ...set.far, place } } : set;

// ---- what is known of one ----------------------------------------------------------------------

export interface KnownThere {
  /** The changes and the checks there, the oldest first. Null until they are known. */
  events: readonly AppEvent[] | null;
  /** The conversations there, with the IDs of that host. */
  calls: readonly Call[];
}

const NOBODY: readonly Call[] = [];

/** What the events of its folder say beside a set of a paired computer. Null for a set of this one. */
export function useKnownThere(far: DaySet["far"]): KnownThere | null {
  const folder = useFolder(far);
  const { data } = useAt(folder, "app.events", far ? eventsOf(far.key) : null);
  const ref = far?.place.computer;
  const calls = useFar(({ computers }) => (ref === undefined ? null : computers[ref]?.calls));
  const events = data?.events ?? null;
  return useMemo(
    () => (far === undefined ? null : { events, calls: calls ?? NOBODY }),
    [far === undefined, events, calls],
  );
}

/** The conversation there that worked on a set last, as the lists of the window have it. */
export function callThere(
  model: Model,
  { task, far }: DaySet,
  events: readonly AppEvent[] | null,
): Call | null {
  if (!far) return null;
  const { kind, id } = taskOf(task);
  const steps = new Set(kind === "step" ? [id] : []);
  const last =
    kind === "call"
      ? id
      : [...(events ?? [])]
          .filter((event) => event.call !== null && trackKeyOf(event, steps) === task)
          .sort(byTime)
          .at(-1)?.call;
  if (last === undefined || last === null) return null;
  const key = keyOf(far.place, last);
  return model.calls.find((call) => call.id === key) ?? null;
}

// ---- the names ---------------------------------------------------------------------------------

/** One question holds so many (`app.words`). */
const WORDS = 100;
/** The instructions that name sets of a folder there, by the folder and the event. */
export type WordsThere = ReadonlyMap<string, string>;

const instructionOf = ({ task }: ChangeSet): number | null => {
  const { kind, id } = taskOf(task);
  return kind === "prompt" ? Number(id) : null;
};

/** The instructions that sets of paired computers are named by: the events here do not have them. */
export function useWordsThere(sets: readonly DaySet[]): WordsThere {
  const wanted = new Map<string, { folder: FolderThere; events: Set<number> }>();
  for (const set of sets) {
    const event = instructionOf(set);
    if (!set.far || event === null) continue;
    const known = wanted.get(set.far.key) ?? { folder: set.far, events: new Set() };
    wanted.set(set.far.key, { ...known, events: known.events.add(event) });
  }
  const folders = [...wanted.values()];
  const answers = useEachAt(
    "app.words",
    // An instruction stays as it was written, so no news ask for it again.
    folders.map(({ folder, events }) => ({
      params: { project: folder.key, events: [...events].sort((a, b) => b - a).slice(0, WORDS) },
      changed: 0,
      isThere: !isAway(folder.place),
    })),
  );
  const keys = JSON.stringify(folders.map(({ folder }) => folder.key));
  return useMemo(() => {
    const each = JSON.parse(keys) as string[];
    return new Map(
      answers.flatMap(({ data }, i) =>
        (data?.words ?? []).map(({ event, text }) => [`${each[i]} ${event}`, text] as const),
      ),
    );
  }, [answers, keys]);
}

/** The step of a plan that a paired computer has of its own. */
const stepOf = (
  { place }: FolderThere,
  id: string,
  computers: Readonly<Record<string, FarComputer>>,
) => computers[place.computer]?.plans[place.project]?.steps.find((step) => step.id === id) ?? null;

/**
 * What a set is called. One of a paired computer has the name of its step, of its instruction or of
 * its conversation there; an ID of that host alone could be that of something else here.
 */
export function setName(model: Model, set: DaySet, words: WordsThere): string {
  if (isOwn(set)) return t("timeTabs.own");
  const { far, task } = set;
  if (!far) return taskName(model, task);
  const { kind, id } = taskOf(task);
  if (kind === "call") return taskName(model, `call:${keyOf(far.place, id)}`);
  if (kind === "step") {
    const isShown = model.plan?.steps.some((step) => step.id === id) === true;
    if (isShown) return taskName(model, task);
    const step = stepOf(far, id, useFar.getState().computers);
    return step ? nameFrom(step.name) : t("pro.task.earlier");
  }
  const text = words.get(`${far.key} ${id}`);
  return text === undefined ? t("pro.task.earlier") : nameFrom(text);
}
