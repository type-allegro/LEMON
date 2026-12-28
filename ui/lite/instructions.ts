// A conversation without a plan (docs/desktop.md 8.7): what the person asked for so far. Nobody said
// how far the last instruction is, so nothing is said about it.
import type { AppEvent, AppRequest, Call, CallId } from "../../shared/app.ts";
import type { Coded } from "../../shared/journal.ts";
import type { Turn } from "./map/free.ts";
import { runOf } from "./model.ts";

/** What an agent does that a line can say without naming a file. */
export const DEEDS = ["read", "edit", "check", "run"] as const satisfies AppEvent["kind"][];
export type Deed = (typeof DEEDS)[number];

export interface Instruction extends Turn {
  text: Coded;
  /** Nobody works on it any more, and the agent did not finish it. */
  stopped: boolean;
  since: number;
  /** What its conversation asks the person now, or what is asked about the work in its copy. */
  asked: AppRequest | null;
  /** What the agent did last for it, while it goes on. */
  does: Deed | null;
}

/** The text of a prompt that calls LEMON and asks for nothing. */
const CALLED = "event.called";
const isDeed = (kind: AppEvent["kind"]): kind is Deed =>
  (DEEDS as readonly string[]).includes(kind);

/** Those that worked at an instruction: in a copy the other agents and a later attempt as well. */
const workedAt = ({ call, calls }: AppEvent): readonly CallId[] =>
  calls ?? (call === null ? [] : [call]);

/**
 * The instructions of a project, the oldest first. The last one of a conversation goes on while the
 * conversation works or waits; every other one is done, or stopped when the agent did not finish it.
 * The result of a copy waits at the last one that an agent of it began with. `deeds` are the newest
 * events of its agents. A call without a task is no instruction: it is there only while the agent
 * works on it.
 */
export function instructions(
  prompts: readonly AppEvent[],
  calls: readonly Call[],
  open: readonly AppRequest[],
  deeds: readonly AppEvent[] = [],
): Instruction[] {
  const states = new Map(calls.map((call) => [call.id, call.state]));
  const runs = new Map(calls.map((call) => [call.id, call.run]));
  // With words that it has not begun with an agent is still at those before them.
  const begun = prompts.filter(({ unsure }) => unsure !== "start");
  const stands = begun.flatMap((one) => workedAt(one).map((call) => [call, one.id] as const));
  const last = new Map(stands);
  const lastOfRun = new Map(stands.map(([call, id]) => [runs.get(call), id]));
  return prompts.flatMap((of): Instruction[] => {
    const { id, at, text, prompt, stopped } = of;
    const worked = workedAt(of);
    const working = worked.filter((call) => {
      const state = last.get(call) === id ? states.get(call) : undefined;
      return state === "working" || state === "waiting";
    });
    const isOf = ({ call }: AppRequest | AppEvent) => call !== null && working.includes(call);
    const asks = (request: AppRequest) => {
      const run = runOf(request);
      return run === null ? isOf(request) && !request.goesOn : lastOfRun.get(run) === id;
    };
    const asked = open.find(asks) ?? null;
    const goes = working.length > 0 || asked !== null;
    if (!goes && text.code === CALLED) return [];
    const waits = asked !== null || working.some((call) => states.get(call) === "waiting");
    const cut = !goes && stopped !== undefined;
    // Every agent of a copy works for its first instruction: what came before this one is not for it.
    const deed = deeds.findLast(
      (one) => isOf(one) && one.prompt === prompt && one.at >= at && isDeed(one.kind),
    );
    return [
      {
        id: String(id),
        state: waits ? "waiting" : goes || cut ? "doing" : "done",
        stopped: cut,
        share: null,
        owners: working.length > 0 ? working : [...worked],
        text,
        since: asked?.at ?? at,
        asked,
        does: deed && isDeed(deed.kind) ? deed.kind : null,
      },
    ];
  });
}

/** The conversation the map is about: one that goes on before one that has ended, the last called. */
export const mainCall = (calls: readonly Call[]): Call | null =>
  calls.reduce<Call | null>((best, call) => {
    if (!best) return call;
    const [a, b] = [best.state === "ended", call.state === "ended"];
    return a === b ? (call.called > best.called ? call : best) : a ? call : best;
  }, null);
