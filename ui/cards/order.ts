// Which requests have a card and which a line, their numbers, and the steps that wait behind one
// (docs/canvas-timeline.md section 5).
import type { AppRequest } from "../../shared/app.ts";
import type { Plan, PlanStep } from "../../shared/plan.ts";
import { isAnswerable, orderOf } from "../common/asks/order.ts";

export interface Stack {
  /** Each has a card of its own, from the oldest. */
  cards: AppRequest[];
  /** Each has a line: waiting where the agent runs, put off, or ended. */
  rows: AppRequest[];
}

/**
 * Every request of the project on screen that can be answered here has a card. A result that was put
 * off has a line until the person opens it again (docs/desktop.md section 11.7). Those of another
 * project are in neither: the screen has a line for them, which goes to that project.
 */
export function stackOf(
  requests: readonly AppRequest[],
  project: string | null,
  chosen: string | null,
  later: ReadonlySet<string>,
): Stack {
  const own = requests.filter((request) => project === null || request.project === project);
  // With none that opens by itself the order is that of all of them: by age, what ended last.
  const all = orderOf(own, null, new Set(own.map(({ id }) => id))).rows;
  const isCard = (request: AppRequest) =>
    isAnswerable(request) && (request.id === chosen || !later.has(request.id));
  return { cards: all.filter(isCard), rows: all.filter((request) => !isCard(request)) };
}

/**
 * The one that is shown alone, where there is room for one: the one the person opened, else the first
 * that can be answered. `connected` are the cards whose computer is there.
 */
export const aloneOf = (
  cards: readonly AppRequest[],
  connected: readonly AppRequest[],
  chosen: string | null,
): AppRequest | null => cards.find(({ id }) => id === chosen) ?? connected[0] ?? cards[0] ?? null;

/**
 * The numbers of the requests that wait in a project, the oldest is 1. A request of another project
 * has none: its step is not on this screen.
 */
export function numbersOf(
  requests: readonly AppRequest[],
  project: string | null,
): ReadonlyMap<string, number> {
  const waiting = requests
    .filter((request) => request.state === "open" && request.project === project)
    .sort((a, b) => a.at - b.at);
  return new Map(waiting.map(({ id }, i) => [id, i + 1]));
}

/** The steps that cannot begin before the step of a request is done, in the order of the plan. */
export function stepsBehind(
  plan: Plan | null | undefined,
  { step, goesOn }: Pick<AppRequest, "step" | "goesOn">,
): PlanStep[] {
  if (!plan || step === null || goesOn) return [];
  const todo = plan.steps.filter(({ state }) => state === "todo");
  const behind = new Set([step]);
  for (let before = 0; before < behind.size;) {
    before = behind.size;
    for (const { id, after } of todo) if (after.some((one) => behind.has(one))) behind.add(id);
  }
  return todo.filter(({ id }) => id !== step && behind.has(id));
}
