// The conversation whose end is told (docs/canvas-timeline.md section 8).
import type { Call } from "../../../shared/app.ts";
import type { SceneStep } from "../../scene/types.ts";

type Ended = Call & { ended: NonNullable<Call["ended"]> };
const isEnded = (call: Call): call is Ended => call.ended !== null;
const lastOf = (calls: readonly Ended[]): Ended | null =>
  calls.reduce<Ended | null>((a, b) => (a && a.ended.at >= b.ended.at ? a : b), null);

/**
 * Of the conversations that called LEMON the one that ended last, when work of the plan stands still
 * for it: a step only it worked on, or all that is left when nobody is there any more. Once LEMON was
 * called again the person has gone on. `calls` are those of the project.
 */
export function endedOf(
  calls: readonly Call[],
  steps: readonly Pick<SceneStep, "look" | "calls">[],
): Ended | null {
  const called = calls.filter(({ origin }) => origin === "called");
  const isOver = ({ ended }: Ended) => called.some((other) => other.called > ended.at);
  const isLeft =
    calls.every(isEnded) && steps.some(({ look }) => look !== "done" && look !== "dropped");
  return lastOf(
    called
      .filter(isEnded)
      .filter(
        (call) =>
          !isOver(call) &&
          (isLeft || steps.some((step) => step.look === "stopped" && step.calls.includes(call.id))),
      ),
  );
}

/** The one of these conversations that ended last. */
export const lastEnded = (calls: readonly Call[], ids: readonly string[]): Ended | null =>
  lastOf(calls.filter(isEnded).filter(({ id }) => ids.includes(id)));
