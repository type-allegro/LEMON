// What the person applied since the window began, for what the host does not say again: where a folder
// went that stood in the way (docs/inside.md section 10), and which result `My turn` has just applied
// (docs/canvas-timeline.md section 14). It is in no record: after a new start of the window it is gone.
import { create } from "zustand";
import type { ApplyDetail, AppRequest, Call, CallId } from "../../../shared/app.ts";
import type { Result } from "../../../shared/host.ts";
import { useData } from "../../state/data.ts";

export type ApplyRequest = AppRequest & { detail: ApplyDetail };
export type Approved = Result<"coderun.approve">;
export type Moved = NonNullable<Approved["moved"]>[number];

/** A result that was applied in the timeline. */
export interface Done {
  /** The Run whose result it was. */
  run: string;
  /** The Run that has what the approval left out. */
  rest: string | null;
  request: ApplyRequest;
  /** The conversations of the work. */
  calls: readonly CallId[];
  /** All files of the work that were applied so far. */
  files: readonly string[];
  isPart: boolean;
  at: number;
  moved: readonly Moved[];
}

interface Kept {
  /** The newest first. */
  done: readonly Done[];
  /** The requests whose card was there and has gone: nothing says a second time that they were applied. */
  said: readonly string[];
  /** By the Run, until the page of its result is left. */
  moved: Readonly<Record<string, readonly Moved[]>>;
}
export const useKept = create<Kept>(() => ({ done: [], said: [], moved: {} }));

export const NO_MOVED: readonly Moved[] = [];

/** Keeps where the folders of an approval went, for the page of its result. */
export function keepMoved(run: string, moved: readonly Moved[] = NO_MOVED): void {
  if (moved.length > 0) useKept.setState((kept) => ({ moved: { ...kept.moved, [run]: moved } }));
}
export function forgetMoved(run: string): void {
  if (run in useKept.getState().moved)
    useKept.setState(({ moved: { [run]: _, ...moved } }) => ({ moved }));
}

/** What the answer to an approval says of the work. The rest of a work comes with what was applied before. */
export function doneOf(
  request: ApplyRequest,
  { run, files, rest = [], moved = [] }: Approved,
  calls: readonly Pick<Call, "id" | "run">[],
): Done {
  const { detail } = request;
  const own = new Set([detail.run, run.successor]);
  return {
    run: detail.run,
    rest: run.successor,
    request,
    calls: calls.flatMap((call) => (call.run !== null && own.has(call.run) ? [call.id] : [])),
    files: [...new Set([...(detail.rest?.applied ?? []), ...files])],
    isPart: rest.length > 0,
    at: run.applied?.at ?? Date.now(),
    moved,
  };
}

/** One card for each work: what is applied of its rest takes the place of what was applied before. */
export const withDone = (all: readonly Done[], one: Done): Done[] => [
  one,
  ...all.filter(({ run }) => run !== one.run && run !== one.request.detail.rest?.of),
];

/** The card that has just been pressed, whose place the applied one takes with the focus. */
let pressed: { run: string; at: number } | null = null;
const FRESH_MS = 2000;

/** Puts what was applied into `My turn`. `onCard`: it was applied there, and the focus goes on to it. */
export function putDone(request: ApplyRequest, approved: Approved, onCard: boolean): void {
  // Without files there is nothing to commit, and nothing to say.
  if (!approved.files?.length) return;
  const one = doneOf(request, approved, useData.getState().calls);
  if (onCard) pressed = { run: one.run, at: performance.now() };
  useKept.setState((kept) => leaves(kept, withDone(kept.done, one)));
}
export const putAway = (run: string): void =>
  useKept.setState((kept) =>
    leaves(
      kept,
      kept.done.filter((one) => one.run !== run),
    ),
  );

/** The cards that stand from now on. What the others said stays said. */
export function leaves({ done, said }: Pick<Kept, "done" | "said">, next: readonly Done[]) {
  const gone = done.filter((one) => !next.includes(one));
  return { done: next, said: [...said, ...gone.map(({ request }) => request.id)] };
}

/** Whether this card comes from a press a moment ago. It is asked once. */
export function isFresh(run: string): boolean {
  const is = pressed?.run === run && performance.now() - pressed.at < FRESH_MS;
  if (is) pressed = null;
  return is;
}

/**
 * Whether a request is a new one of the same work, which takes the place of what was applied. The rest
 * of the approval is none: its card stands below, and the files that were applied can still be committed.
 */
export function isNewOf(
  { run, rest, request, calls, at }: Pick<Done, "run" | "rest" | "request" | "calls" | "at">,
  { id, state, at: asked, call, detail }: AppRequest,
): boolean {
  if (state !== "open" || id === request.id || asked <= at) return false;
  if (detail.kind === "apply" && detail.rest?.of === run) return false;
  if (detail.kind === "apply" || detail.kind === "conflict")
    return detail.run === run || detail.run === rest;
  return call !== null && calls.includes(call);
}
