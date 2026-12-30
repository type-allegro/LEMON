// The project as both screens draw it at an earlier moment (docs/canvas-timeline.md section 6): the
// steps by their times, the percentage by `plan.changes`, and who was there and what waited by the events
// up to then. How far an unfinished step was is not kept, so it is not said.
import type { AppEvent, Call, CallId } from "../../shared/app.ts";
import type { Tool } from "../../shared/journal.ts";
import type { Feature } from "../../shared/plan.ts";
import { AGENTS } from "../base/product.ts";
import { firstIndex, onceOf, whoOf } from "../pro/timeline/calc/index.ts";
import { drawn, type Asked } from "./scene.ts";
import { eventsAt, isThere, joinedOf, knownThen, placed, waitEvents, type Told } from "./then.ts";
import type { Scene, SceneFeature } from "./types.ts";

/** The events of each conversation, in the order of time. */
const byCall = onceOf((events: readonly AppEvent[]) => {
  const all = new Map<CallId, AppEvent[]>();
  for (const event of events) {
    if (event.call === null) continue;
    const own = all.get(event.call);
    if (own) own.push(event);
    else all.set(event.call, [event]);
  }
  return all;
});

/** The scene of `at`. `told.events` are all events of the project. */
export function scenePast(told: Told, at: number): Scene {
  const { plan, calls, events, changes } = told;
  const known = plan && plan.created <= at ? knownThen(told, plan)(at) : null;
  // What the plan says of it now is no answer: an earlier moment has the last change before it.
  const change = changes.find((one) => one.at <= at);
  const isDone = known !== null && known.steps.some(({ state }) => state === "done");
  const isOpen =
    known !== null && known.steps.some(({ state }) => state === "todo" || state === "doing");
  const joined = new Map(plan ? joinedOf(told, plan).map((one) => [one.call.id, one.at]) : []);
  const waits = eventsAt({ events: waitEvents(events), calls }, at).filter(
    ({ until }) => until === null,
  );
  const asking = new Set(waits.map(({ call }) => call));
  return drawn(told, at, known, {
    past: true,
    state: known?.proposed
      ? "proposed"
      : plan?.state === "done" && isDone && !isOpen
        ? "done"
        : "active",
    calls: calls.flatMap((call) => {
      const own = byCall(events).get(call.id) ?? [];
      const next = firstIndex(own.length, (i) => own[i]!.at > at);
      const last = own[next - 1];
      if (last === undefined && (joined.get(call.id) ?? Infinity) > at) return [];
      const state = asking.has(call.id) ? "waiting" : stateAt(call, own, next, at);
      return [
        {
          ...{ id: call.id, agent: call.agent, title: call.title, state },
          ...{
            ended: isThere(call, at) ? null : call.ended,
            does: last?.kind ?? null,
            limit: null,
          },
          ...placed(told, call.id),
        },
      ];
    }),
    asked: waits.map((event): Asked => ({
      ...{ id: String(event.id), at: event.at, title: event.text, step: event.step },
      ...{ call: event.call, agent: agentOf(event), holds: true, request: null },
    })),
    value: change?.after ?? null,
    was: null,
    percentOf,
  });
}

/** A turn goes from an instruction to the last thing before the next one. */
function stateAt(call: Call, own: readonly AppEvent[], next: number, at: number): Call["state"] {
  if (!isThere(call, at)) return "ended";
  if (next === own.length) return next === 0 || call.state === "ended" ? "idle" : call.state;
  const goesOn = own.slice(0, next).some(({ until }) => until === null || until > at);
  return next > 0 && (goesOn || own[next]!.kind !== "prompt") ? "working" : "idle";
}

const agentOf = (event: AppEvent): Tool | null => {
  const who = whoOf(event);
  return who in AGENTS ? (who as Tool) : null;
};

/** Of a feature only its beginning and its end are known. */
function percentOf(_feature: Feature, looks: SceneFeature["looks"]): number | null {
  const count = looks.todo + looks.doing + looks.waiting + looks.stopped + looks.done;
  if (count === 0) return null;
  return looks.done === count ? 100 : looks.todo === count ? 0 : null;
}
