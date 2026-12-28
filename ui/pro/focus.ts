// What is marked everywhere at once (docs/desktop.md sections 12.3 and 12.4): the thing the person
// selected, or without one what the open request is about. The tree and the map mark the file, the
// timeline its track.
import { useMemo } from "react";
import type { AppEvent, AppRequest } from "../../shared/app.ts";
import { openRequests, useData } from "../state/data.ts";
import { useView } from "../state/view.ts";
import { trackOfRun } from "./copy.ts";
import { useRecorded } from "./data/recorded.ts";
import { usePro, type Selected } from "./state.ts";
import { eventOf, trackKeyOf, trackOf, type Timeline } from "./timeline/calc/index.ts";

export interface Focus {
  /** The file. */
  path: string | null;
  /** The key of the track. */
  task: string | null;
}

export interface FocusInput {
  selected: Selected | null;
  /** The request that is open on screen. */
  request: Pick<AppRequest, "call" | "step" | "detail"> | null;
  model: Timeline;
  /** The earlier time that is shown, null for now. */
  at: number | null;
}

const NOTHING: Focus = { path: null, task: null };

const keyOf = (model: Timeline, event: AppEvent) =>
  trackKeyOf(event, new Set(model.plan?.steps.map((step) => step.id)));

/** The file the task was at last. */
function fileOf(model: Timeline, key: string): string | null {
  const track = trackOf(model, key);
  let newest: AppEvent | null = null;
  for (const lane of track ? [...track.lanes, ...(track.whole ? [track.whole] : [])] : []) {
    const event = lane.events.findLast(({ files }) => files.length > 0);
    if (event && (!newest || event.at > newest.at)) newest = event;
  }
  return newest?.files[0] ?? null;
}

/** The files a request would change come first: they are what the person decides about. */
function askedFile({ detail }: Pick<AppRequest, "detail">): string | null {
  if (detail.kind === "conflict") return detail.path;
  return detail.kind === "tool" || detail.kind === "apply" ? (detail.files[0]?.path ?? null) : null;
}

function ofRequest(request: NonNullable<FocusInput["request"]>, model: Timeline): Focus {
  const { events } = model;
  const own = (event: AppEvent) => event.call !== null && event.call === request.call;
  const at = events.findLast((event) => own(event) && event.files.length > 0)?.files[0] ?? null;
  const newest = events.findLast(own);
  const path = at ?? askedFile(request);
  // The result of a Run waits where its work stands; its `step` is the one its agents were on last.
  const { detail } = request;
  if (detail.kind === "apply" || detail.kind === "conflict")
    return { path, task: trackOfRun(model, detail.run) };
  const step = model.plan?.steps.some(({ id }) => id === request.step) ? request.step : null;
  return { path, task: step !== null ? `step:${step}` : newest ? keyOf(model, newest) : null };
}

export function focusOf({ selected, request, model, at }: FocusInput): Focus {
  if (selected?.kind === "file") return { path: selected.path, task: null };
  if (selected?.kind === "task")
    return { path: selected.path ?? fileOf(model, selected.key), task: selected.key };
  if (selected?.kind === "event") {
    const event = eventOf(model, selected.id);
    if (!event) return NOTHING;
    return { path: event.files[0] ?? null, task: keyOf(model, event) };
  }
  return request !== null && at === null ? ofRequest(request, model) : NOTHING;
}

/** The last answer: the tree, the map and the timeline ask for the same. */
let last: { input: FocusInput; focus: Focus } | null = null;

function same(a: FocusInput, b: FocusInput): boolean {
  return (
    a.model === b.model && a.selected === b.selected && a.request === b.request && a.at === b.at
  );
}

function focusNow(input: FocusInput): Focus {
  if (last === null || !same(last.input, input)) last = { input, focus: focusOf(input) };
  return last.focus;
}

/**
 * The request whose card is open: the one the person opened, else the oldest. Null when it is of
 * another project than the one on screen (section 5.8). With `is` the same among the requests of one
 * kind in this project, whichever card is open.
 */
export function useOpenRequest(is?: (request: AppRequest) => boolean): AppRequest | null {
  const project = useView((view) => view.project);
  const chosen = useView((view) => view.request);
  return useData((data) => {
    const isHere = (request: AppRequest) => request.project === project;
    const open = openRequests(data).filter((request) => !is || (isHere(request) && is(request)));
    const top = open.find((request) => request.id === chosen) ?? open[0];
    return top && isHere(top) ? top : null;
  });
}

/** What is marked now. */
export function useFocus(): Focus {
  const selected = usePro((pro) => pro.selected);
  // No request is open at an earlier time, whichever it is: a playhead that moves draws nobody again.
  const isNow = usePro((pro) => pro.at === null);
  const open = useOpenRequest();
  const request = isNow ? open : null;
  const path = useRecorded(({ model }) => focusNow({ selected, request, model, at: null }).path);
  const task = useRecorded(({ model }) => focusNow({ selected, request, model, at: null }).task);
  return useMemo(() => ({ path, task }), [path, task]);
}
