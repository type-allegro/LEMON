// The agents at the files of the tree (docs/desktop.md section 12.2): who works on a file now, else
// who changed it today while no commit holds it yet.
import type { AppRequest, Call, ChangedPath } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import { AGENTS } from "../../base/index.ts";
import { activityOf } from "../map/calc/marks.ts";
import type { Past, Timeline } from "../timeline/calc/index.ts";
import { kept } from "../side/kept.ts";

/** By the path of the file. */
export type Who = Readonly<Record<string, readonly Tool[]>>;

const isTool = (who: string): who is Tool => who in AGENTS;

/** The agents at one file, in the order in which their conversations were called. */
function inOrder(
  { calls, events }: Pick<Timeline, "calls" | "events">,
  path: string,
  agents: readonly Tool[],
): readonly Tool[] {
  if (agents.length < 2) return agents;
  const here = new Set(events.flatMap(({ call, files }) => (files.includes(path) ? [call] : [])));
  const order = calls
    .filter(({ id }) => here.has(id))
    .sort((a, b) => a.called - b.called)
    .map(({ agent }) => agent);
  return [...agents].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/**
 * Who changed the files `open` since the last commit that holds them. What LEMON applied from a copy
 * is not an agent's change of the project: the properties of the file name the task. A conversation
 * that ended with a step in progress has left its files as they are, and nobody is at them (14.2).
 */
function whoChanged(
  { events, calls, plan }: Timeline,
  since: number,
  open: ReadonlySet<string>,
): Map<string, Tool[]> {
  const going = new Set(
    plan?.steps.flatMap(({ state, owners }) => (state === "doing" ? owners : [])),
  );
  const isOut = ({ id, run, ended }: Call) => run !== null || (ended !== null && going.has(id));
  const out = new Map<string, Tool[]>();
  const nobody = new Set(calls.filter(isOut).map(({ id }) => id));
  const committed = new Set<string>();
  for (let i = events.length - 1; i >= 0 && events[i]!.at >= since; i--) {
    const { kind, ok, call, actor, files } = events[i]!;
    if (kind === "commit") for (const path of files) committed.add(path);
    if (kind !== "edit" || ok === false || !isTool(actor) || nobody.has(call ?? "")) continue;
    for (const path of files) {
      const known = out.get(path) ?? [];
      if (open.has(path) && !committed.has(path) && !known.includes(actor))
        out.set(path, [...known, actor]);
    }
  }
  return out;
}

/** Who works on which file now, by its path. */
export const worksNow = (model: Timeline, requests: readonly AppRequest[]) =>
  activityOf({ calls: [...model.calls], requests: [...requests] }, model.events);

/** `since`: the beginning of the day. `files`: what no commit holds yet. */
export const whoIsAt = kept(
  (
    model: Timeline,
    requests: readonly AppRequest[],
    since: number,
    files: readonly ChangedPath[],
  ): Who => {
    const at = whoChanged(model, since, new Set(files.map(({ path }) => path)));
    for (const [path, { who }] of worksNow(model, requests)) at.set(path, who);
    return Object.fromEntries([...at].map(([path, who]) => [path, inOrder(model, path, who)]));
  },
);

/** Who worked on which file at an earlier time (12.9): what had ended then is not named. */
export const whoWasAt = kept((model: Timeline, { files }: Pick<Past, "files">): Who => {
  const at = new Map<string, Tool[]>();
  for (const { path, who, going } of files) {
    const known = at.get(path) ?? [];
    if (going && isTool(who) && !known.includes(who)) at.set(path, [...known, who]);
  }
  return Object.fromEntries([...at].map(([path, who]) => [path, inOrder(model, path, who)]));
});
