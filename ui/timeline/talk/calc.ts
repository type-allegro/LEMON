// Which conversation the tab `Conversation` is about, which others the project has, and what the tab
// tells of work that was started in the app (docs/inside.md section 3). Pure: no React, no DOM.
import type { AppEvent, AppRequest, Call, CallId } from "../../../shared/app.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import { callsIn, changesAt, partFor, partsOf, type Part } from "../../pro/start/calc/work.ts";
import type { Track } from "../../pro/timeline/calc/index.ts";
import { followedOf } from "../../scene/followed.ts";
import type { FileChange } from "../bench/files.ts";

/** The agents of a Run follow from its conversations alone, whatever was recorded of them. */
const UNRECORDED: Track = {
  ...{ key: "", kind: "call", id: "", lanes: [], whole: null },
  ...{ first: 0, last: 0 },
};

/** The agents of the Run a conversation works in, each with its newest conversation. */
const agentsOf = (calls: readonly Call[], runs: readonly CodeRun[], call: CallId): Part[] =>
  partsOf(UNRECORDED, calls, runs, call);

/** The place of a conversation in its Run. Null for one in the folder of the project. */
export function partIn(
  calls: readonly Call[],
  runs: readonly CodeRun[],
  call: Call,
): { part: Part | null; copies: readonly string[] } {
  if (call.run === null) return { part: null, copies: [] };
  const parts = agentsOf(calls, runs, call.id);
  return {
    part: parts.find((part) => part.call === call.id) ?? null,
    copies: parts.flatMap(({ copy }) => (copy === null ? [] : [copy])),
  };
}

/**
 * The conversations of a project that can be looked at: those that live first, as they came, then the
 * others, the one that ended last before them. Where an agent of a Run began anew, its newer
 * conversation stands for it.
 */
export function listed(calls: readonly Call[], runs: readonly CodeRun[]): Call[] {
  const newest = new Map<string, ReadonlySet<CallId>>();
  const isNewest = ({ id, run }: Call): boolean => {
    if (run === null) return true;
    const known =
      newest.get(run) ?? new Set(agentsOf(calls, runs, id).map((part) => part.call as CallId));
    newest.set(run, known);
    return known.has(id);
  };
  const all = calls.filter(isNewest);
  return [
    ...all.filter(({ ended }) => ended === null).sort((a, b) => a.called - b.called),
    ...all.filter(({ ended }) => ended !== null).sort((a, b) => b.ended!.at - a.ended!.at),
  ];
}

/**
 * The conversation the person chose, while the project has it, else the one that is followed. Where
 * nothing was called it is the work that was started last, one that lives before one that ended.
 */
export function chosenIn(calls: readonly Call[], chosen: CallId | null): Call | null {
  const own = calls.find(({ id }) => id === chosen) ?? followedOf(calls);
  if (own) return own;
  const all = listed(calls, []);
  return all.findLast(({ ended }) => ended === null) ?? all[0] ?? null;
}

/** The conversation that goes on for the agent of this one, which is this one itself at first. */
export function goesOnIn(calls: readonly Call[], runs: readonly CodeRun[], call: Call): Call {
  if (call.run === null) return call;
  const next = partFor(agentsOf(calls, runs, call.id), call.id);
  return calls.find(({ id }) => id === next?.call) ?? call;
}

/**
 * The first instruction of the Run a conversation works in, which the events of all its agents follow.
 * Null in the folder, where a conversation is known by its own events.
 */
export function beganWith(
  events: readonly AppEvent[],
  calls: readonly Call[],
  call: Call,
): number | null {
  if (call.run === null) return null;
  const own = new Set<CallId | null>(callsIn(calls, call.id).map(({ id }) => id));
  const asked = ({ id, kind, prompt }: AppEvent) => prompt ?? (kind === "prompt" ? id : null);
  const its = events.find((event) => own.has(event.call) && asked(event) !== null);
  return its ? asked(its) : null;
}

/**
 * Where the tab of the changes shows what this work changed: the result of its Run, or the set with its
 * last change in the folder. Null when nothing of it is among the changes since `today`.
 */
export function changeOf(
  { run, events }: { run: CodeRun | null; events: readonly AppEvent[] },
  steps: ReadonlySet<string>,
  today: number,
): string | null {
  if (run) return run.applied && run.applied.at >= today ? `run:${run.id}` : null;
  const now = events.filter(({ at, until }) => (until ?? at) >= today);
  return changesAt("", now, steps) || null;
}

/** The file that was changed last in one place (`Place.id`), for work in a copy. */
export function fileOf(files: readonly FileChange[], place: string): string | null {
  let [last, newest]: [string | null, number] = [null, -Infinity];
  for (const { path, places } of files) {
    const own = places.find(({ id }) => id === place);
    const at = own?.edits[0]?.at ?? 0;
    if (own && at > newest) [last, newest] = [path, at];
  }
  return last;
}

/** The open request to apply the result of a Run. */
export const resultOf = (open: readonly AppRequest[], run: string | null): AppRequest | undefined =>
  open.find(({ detail }) => detail.kind === "apply" && detail.run === run);
