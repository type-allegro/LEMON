// What the map shows now or at the time of the playhead (docs/desktop.md sections 12.3 and 12.9), put
// together from what the parts of Pro share. Nothing is asked for here that they do not have.
import { useMemo, useState } from "react";
import { create } from "zustand";
import type { AppRequest } from "../../../shared/app.ts";
import type { FlowGraph } from "../../../shared/flow.ts";
import { useData } from "../../state/data.ts";
import {
  useChanges,
  useDay,
  useImpact,
  usePast,
  usePastOf,
  useRecorded,
  useUses,
} from "../data/index.ts";
import { focusOf, useFocus, useOpenRequest } from "../focus.ts";
import { usePro } from "../state.ts";
import { trackOf, type Timeline } from "../timeline/calc/index.ts";
import { activityOf, activityThen, marksOf, nextFiles, type Layer } from "./calc/marks.ts";
import { reachOf, reachUses, touchedUses } from "./calc/reach.ts";
import type { Marks, TestRun, Use } from "./calc/types.ts";
import { useEye } from "./eye.ts";
import { checksThen, laterFiles, lastRun } from "./past.ts";
import { steady } from "./same.ts";

/** What the person opened and closed on the map. It is how the project is shown, not what it is. */
interface Folds {
  project: string | null;
  open: ReadonlySet<string>;
  closed: ReadonlySet<string>;
}
const NONE: ReadonlySet<string> = new Set();
const useAllFolds = create<Folds>(() => ({ project: null, open: NONE, closed: NONE }));

export const useFolds = (project: string): Pick<Folds, "open" | "closed"> => {
  const folds = useAllFolds();
  return folds.project === project ? folds : { open: NONE, closed: NONE };
};

/** Opens or closes a cluster, the row for the rest of a box, or a long sheet, by its ID. */
export function fold(project: string, id: string, isOpen: boolean): void {
  const now = useAllFolds.getState();
  const [open, closed] = [now.open, now.closed].map(
    (ids) => new Set(now.project === project ? ids : []),
  );
  open![isOpen ? "add" : "delete"](id);
  closed![isOpen ? "delete" : "add"](id);
  useAllFolds.setState({ project, open, closed });
}

export interface Shown {
  project: string;
  /** Its name. */
  name: string;
  graph: FlowGraph;
  /** The files that are no source. */
  others: readonly string[];
  marks: Marks;
  /** The marked file, and whether the person chose it: only then it has a frame of its own. */
  marked: string | null;
  isChosen: boolean;
  run: TestRun | null;
  /** The white lines. */
  uses: readonly Use[];
  /** They show the reach of the marked file. */
  isReach: boolean;
  /** An earlier time, null for now. */
  at: number | null;
}

const NO_REQUESTS: readonly AppRequest[] = [];
const NO_PATHS: readonly string[] = [];

/** Every file the index knows by its path. */
function filesOf({ nodes, others = [] }: FlowGraph): Set<string> {
  const paths = new Set(others);
  for (const { level, path } of nodes) if (level === "file" || level === "asset") paths.add(path);
  return paths;
}

const NO_LAYERS: ReadonlySet<Layer> = new Set();

/** What the map shows beside the names: what the person switched on, nothing where only names are drawn. */
export function useLayers(): ReadonlySet<Layer> {
  const layers = usePro((pro) => pro.layers);
  return useEye((eyes) => eyes?.isPlain ?? false) ? NO_LAYERS : layers;
}

/** The files the task changed up to now, or to an earlier time. */
function touchedBy(model: Timeline, task: string | null, at: number): readonly string[] {
  const track = task === null ? null : trackOf(model, task);
  if (!track) return NO_PATHS;
  const paths = track.lanes
    .flatMap(({ events }) => events)
    .filter((event) => event.kind === "edit" && event.at <= at)
    .flatMap(({ files }) => files);
  return [...new Set(paths)].sort();
}

/** The task whose calls are drawn: the one that is marked, else the one whose request is open. */
function useTask(): string | null {
  const { task } = useFocus();
  const request = useOpenRequest();
  const at = usePro((pro) => pro.at);
  const asks = useRecorded(({ model }) => focusOf({ selected: null, request, model, at }).task);
  return task ?? asks;
}

/** The marks, with the same object for a file that shows the same as before. */
function useSteady(
  now: ReadonlyMap<string, Marks extends ReadonlyMap<string, infer M> ? M : never>,
) {
  const [last, setLast] = useState<{ now: typeof now; marks: Marks }>({ now, marks: now });
  if (last.now === now) return last.marks;
  const marks = steady(last.marks, now);
  setLast({ now, marks });
  return marks;
}

function useMarks(graph: FlowGraph, marked: string | null) {
  const layers = useLayers();
  const past = usePast();
  const model = useRecorded((recorded) => recorded.model);
  const project = useRecorded((recorded) => recorded.project);
  const every = useData((data) => data.requests);
  const changes = useChanges((all) => all.files);
  const requests = useMemo(
    () => (past ? NO_REQUESTS : every.filter((request) => request.project === project)),
    [every, project, past],
  );
  const { calls, events } = model;
  const activity = useMemo(
    () =>
      past
        ? activityThen(past, { calls, events })
        : activityOf({ calls: [...calls], requests: [...requests] }, events),
    [past, calls, events, requests],
  );
  const next = useMemo(() => nextFiles({ requests: [...requests] }), [requests]);
  const checks = useMemo(
    () => (past ? checksThen(graph, model, past.at) : graph),
    [graph, model, past],
  );
  const notYet = past?.notYet;
  const later = useMemo(
    () => (notYet && notYet.size > 0 ? laterFiles({ notYet }, filesOf(graph)) : undefined),
    [notYet, graph],
  );

  const wanted = layers.has("reach") ? marked : null;
  const impact = useImpact(wanted).data;
  const taken = useUses(wanted === null ? NO_PATHS : [wanted]).data;
  const reach = useMemo(
    () => (impact && taken && wanted !== null ? reachOf(impact, taken.uses) : null),
    [impact, taken, wanted],
  );
  const marks = useMemo(
    () => marksOf({ layers, activity, next, changes, graph: checks, reach, later }),
    [layers, activity, next, changes, checks, reach, later],
  );
  return { marks: useSteady(marks), reach };
}

function useCalls(at: number | null): readonly Use[] {
  const task = useTask();
  const model = useRecorded((recorded) => recorded.model);
  // They say what the work touches, so they go with the switch that shows the work.
  const isOn = useLayers().has("activity");
  const touched = useMemo(
    () => (isOn ? touchedBy(model, task, at ?? Infinity) : NO_PATHS),
    [isOn, model, task, at],
  );
  const { data } = useUses(touched, useDay());
  const files = useChanges((all) => all.files);
  const changed = useMemo(() => new Set(files.map(({ path }) => path)), [files]);
  return useMemo(
    () => (data ? touchedUses(data.uses, new Set(touched), changed) : []),
    [data, touched, changed],
  );
}

/** Everything the canvas draws. `graph` is what the index knows of the project. */
export function useShown(project: string, graph: FlowGraph): Shown {
  const name = useData((data) => data.projects.find((one) => one.id === project)?.name ?? "");
  const at = usePro((pro) => pro.at);
  const isChosen = usePro((pro) => pro.selected?.kind === "file");
  const { path: marked } = useFocus();
  const { marks, reach } = useMarks(graph, marked);
  const calls = useCalls(at);
  const model = useRecorded((recorded) => recorded.model);
  const gone = usePastOf((past) => past.gone);
  const run = useMemo(() => lastRun(model, at ?? Infinity), [model, at]);
  const others = useMemo(() => [...(graph.others ?? []), ...(gone ?? [])], [graph, gone]);
  const uses = useMemo(() => (reach ? reachUses(reach) : calls), [reach, calls]);
  return useMemo(
    () => ({
      ...{ project, name, graph, others, marks, marked, isChosen, run, uses, at },
      isReach: reach !== null,
    }),
    [project, name, graph, others, marks, marked, isChosen, run, uses, at, reach],
  );
}
