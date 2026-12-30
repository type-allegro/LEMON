// Which line about a conversation or an agent stands under the title bar (docs/desktop.md chapter
// 14, sections 4.5 and 5.9). The lines about the host come before all of these.
import type { AppRequest, Call } from "../../../shared/app.ts";
import type { AgentState } from "../../../shared/bridge.ts";
import type { Plan } from "../../../shared/plan.ts";

export type Line =
  /** Codex does not run the hook until the person trusted it. */
  | { kind: "trust"; id: string }
  /** Another conversation runs in the terminal of this one. */
  | { kind: "cleared"; id: string; call: Call }
  /** The turn ended before the person started the plan, and the button to start it went with it. */
  | { kind: "proposed"; id: string; call: Call }
  | { kind: "ended"; id: string; call: Call };

export interface Told {
  agents: readonly AgentState[] | null;
  calls: readonly Call[];
  requests: readonly AppRequest[];
  /** The project on screen. */
  project: string | null;
  /** The plan of that project. */
  plan: Plan | null | undefined;
  /** Its new conversations connect by themselves: none of them has to be called. */
  joins?: boolean;
  /** The IDs of the lines the person closed. */
  closed: ReadonlySet<string>;
  /**
   * The screen has a card for a conversation that left a step open, as the canvas and the timeline
   * do (docs/canvas-timeline.md section 9): the line does not say the same above it.
   */
  cards?: boolean;
}

type Ended = Call & { ended: NonNullable<Call["ended"]> };
const isEnded = (call: Call): call is Ended => call.state === "ended" && call.ended !== null;

const KIND = {
  cleared: "cleared",
  switched: "cleared",
  closed: "ended",
  gone: "ended",
} as const satisfies Record<Ended["ended"]["how"], Line["kind"]>;

/** Whether another conversation took over, so that the end of this one says nothing any more. */
const isOver = (call: Ended, calls: readonly Call[]): boolean =>
  calls.some(
    (other) =>
      other.id !== call.id &&
      (other.called > call.ended.at ||
        // `/resume` to one that was called before: it goes on by itself (5.9).
        (call.ended.how === "switched" && other.agent === call.agent && !isEnded(other))),
  );

/**
 * Whether the conversation left a step open (5.9): everyone who worked on the step has ended, and this
 * one was the last of them.
 */
function leftOpen(call: Call, { plan, calls }: Told): boolean {
  const gone = new Set(calls.filter(({ state }) => state === "ended").map(({ id }) => id));
  return (
    plan?.steps.some(
      ({ state, owners }) =>
        state === "doing" && owners.at(-1) === call.id && owners.every((owner) => gone.has(owner)),
    ) ?? false
  );
}

/** Whether Codex is connected and does not run the hook yet. */
export function needsTrust(agents: Told["agents"]): boolean {
  const codex = agents?.find(({ agent }) => agent === "codex");
  return codex?.trust === "needed" && codex.connected !== "no";
}

/**
 * The conversation to start the plan in, while nothing asks about the plan and no agent of the project works:
 * the one that made it, or the last one called when that is over.
 */
function startsIn({ plan, requests, calls, project }: Told, here: readonly Call[]): Call | null {
  if (plan?.state !== "proposed") return null;
  if (
    requests.some((one) => one.kind === "plan" && one.project === project && one.state === "open")
  )
    return null;
  // Work that the app started counts too: it can be on its way to begin the plan.
  const isAtRest = ({ state }: Call): boolean => state === "ended" || state === "idle";
  if (calls.some((call) => call.project === project && !isAtRest(call))) return null;
  const open = here.filter(({ state }) => state !== "ended");
  const made = plan.steps[0]?.by.conversation;
  return (
    open.find(({ id }) => id === made) ??
    open.reduce<Call | null>((a, b) => (a && a.called >= b.called ? a : b), null)
  );
}

/** The ID of the line about the trust. */
export const TRUST_LINE = "trust";

export function lineOf(told: Told): Line | null {
  const { agents, calls, project, closed, plan } = told;
  if (needsTrust(agents) && !closed.has(TRUST_LINE)) return { kind: "trust", id: TRUST_LINE };

  const here = calls.filter((call) => call.project === project && call.origin === "called");
  const last = (kind: "cleared" | "ended"): Line | null => {
    const call = here
      .filter(isEnded)
      .filter((one) => KIND[one.ended.how] === kind && !isOver(one, here))
      .reduce<Ended | null>((a, b) => (a && a.ended.at >= b.ended.at ? a : b), null);
    if (!call) return null;
    if (kind === "ended" && told.cards && leftOpen(call, told)) return null;
    // An end that comes later is another line, whatever was closed before.
    const id = `${kind} ${call.id} ${call.ended.at}`;
    return closed.has(id) ? null : { kind, id, call };
  };
  const proposed = (): Line | null => {
    const call = startsIn(told, here);
    const id = `proposed ${plan?.id} ${plan?.seq}`;
    return call && !closed.has(id) ? { kind: "proposed", id, call } : null;
  };
  return (told.joins ? null : last("cleared")) ?? proposed() ?? last("ended");
}
