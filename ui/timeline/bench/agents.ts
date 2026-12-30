// What each agent does now (SPEC.md 8.1, the status row).
import type { AppEvent, CallId } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import { AGENT_ORDER } from "../../base/product.ts";
import { clipKindOf } from "../../pro/timeline/calc/index.ts";
import type { Scene } from "../../scene/types.ts";
import { whereIs } from "../../state/keyed.ts";

export type Doing =
  | "edit"
  | "read"
  | "plan"
  | "check"
  | "failed"
  | "bench"
  | "work"
  | "waiting"
  | "stopped"
  | "limit"
  | "turn"
  | "done"
  | "idle";

/** What a conversation does, by the last thing it did. A wait of its own says nothing here. */
function doingOf(events: readonly AppEvent[], call: string): Doing {
  const last = events.findLast((event) => {
    const kind = event.call === call ? clipKindOf(event) : null;
    return kind !== null && kind !== "wait";
  });
  const kind = last ? clipKindOf(last) : null;
  if (!last || kind === null) return "work";
  if (kind === "read" || kind === "plan") return kind;
  if (kind === "edit") return last.ok === false ? "work" : "edit";
  if (kind === "check" && last.ok === false) return "failed";
  // A check or a measurement that is over: its agent goes on with something it has not said yet.
  if (last.until !== null || kind === "run" || kind === "merge" || kind === "wait") return "work";
  return kind;
}

export interface AgentNow {
  agent: Tool;
  does: Doing;
  /** The conversation in which it does that. */
  call: CallId;
}

/** The paired computer of a conversation, null for one of this computer and for none. */
const computerOf = (call: CallId | null | undefined): string | null =>
  whereIs(call ?? null)?.computer ?? null;

/**
 * The agents of the project, and what each does: those on this computer, then those on each paired one.
 * One that works on a step does that, whatever else waits; then comes what stands still, and last what
 * is still to come.
 */
export function agentsNow(
  { calls, steps, requests, end }: Pick<Scene, "calls" | "steps" | "requests" | "end">,
  events: readonly AppEvent[],
): AgentNow[] {
  const expected = Object.values(end?.steps ?? {});
  const computers = [...new Set([null, ...calls.map(({ id }) => computerOf(id))])];
  const all = computers.flatMap((computer) => AGENT_ORDER.map((agent) => ({ agent, computer })));
  return all.flatMap(({ agent, computer }) => {
    const own = calls.filter((call) => call.agent === agent && computerOf(call.id) === computer);
    if (own.length === 0) return [];
    const ids = new Set(own.map(({ id }) => id));
    const working = own.find(({ step, ended }) => {
      const on = steps.find(({ id }) => id === step);
      return ended === null && on?.look === "doing" && on.limit == null;
    });
    const isMine = ({ calls: all }: { calls: readonly string[] }) => ids.has(all.at(-1) ?? "");
    // Where nothing says which one it is: one that lives, the last that came before the others.
    const last = own.findLast(({ ended }) => ended === null) ?? own.at(-1)!;
    const now = (does: Doing, call?: CallId | null): AgentNow[] => [
      { agent, does, call: call && ids.has(call) ? call : last.id },
    ];
    if (working) return now(doingOf(events, working.id), working.id);
    const asks = requests.find(
      ({ agent: by, holds, call }) => by === agent && holds && computerOf(call) === computer,
    );
    if (asks) return now("waiting", asks.call);
    // Without a plan, or beside it, a conversation works on no step.
    const free = own.find((call) => call.state === "working" && call.step === null);
    const limited = own.find((call) => call.limit != null && call.ended === null);
    if (limited && !free) return now("limit", limited.id);
    const stood = steps.find((step) => step.look === "stopped" && isMine(step));
    if (stood) return now("stopped", stood.calls.at(-1));
    if (free) return now(doingOf(events, free.id), free.id);
    const next = expected.find(({ why, call }) => why === "todo" && ids.has(call ?? ""));
    if (next) return now("turn", next.call);
    const did = steps.findLast((step) => step.look === "done" && isMine(step));
    return did ? now("done", did.calls.at(-1)) : now("idle");
  });
}
