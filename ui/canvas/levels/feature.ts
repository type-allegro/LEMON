// What a feature is as a whole at 25 % (docs/canvas-timeline.md section 12). Pure.
import type { SceneFeature, SceneStep, StepLook } from "../../scene/types.ts";

/**
 * Waiting when one of its steps waits, else stopped or being done as one of them is. One with steps
 * that are done and others to do was begun, also while nobody works on it.
 */
export function lookOf({ looks }: Pick<SceneFeature, "looks">): StepLook {
  if (looks.waiting > 0) return "waiting";
  if (looks.stopped > 0) return "stopped";
  if (looks.doing > 0) return "doing";
  if (looks.todo > 0) return looks.done > 0 ? "doing" : "todo";
  if (looks.done > 0) return "done";
  return looks.dropped > 0 ? "dropped" : "todo";
}

/** The number of the oldest request one of these steps waits for: the oldest has the lowest. */
export function numberOf(steps: readonly Pick<SceneStep, "look" | "number">[]): number | null {
  const numbers = steps.flatMap(({ look, number }) =>
    look === "waiting" && number !== null ? [number] : [],
  );
  return numbers.length > 0 ? Math.min(...numbers) : null;
}

/** The number a feature shows. `isMute`: all that is asked was read of paired computers that are away. */
export function waitsOf(steps: readonly Pick<SceneStep, "look" | "number" | "place">[]): {
  number: number | null;
  isMute: boolean;
} {
  const now = numberOf(steps.filter(({ place }) => (place?.away ?? null) === null));
  if (now !== null) return { number: now, isMute: false };
  const read = numberOf(steps);
  return { number: read, isMute: read !== null };
}

/** What needs the person comes first, then what goes on, then what comes next. */
const FIRST: readonly StepLook[] = ["waiting", "stopped", "doing", "todo", "done"];

/** The step a level begins with that is about this feature. Null for one without steps. */
export function beginOf(
  steps: readonly Pick<SceneStep, "id" | "look" | "number">[],
): string | null {
  const oldest = numberOf(steps);
  const asks = oldest !== null && steps.find(({ number }) => number === oldest);
  if (asks) return asks.id;
  for (const look of FIRST) {
    const step = steps.find((one) => one.look === look);
    if (step) return step.id;
  }
  return steps[0]?.id ?? null;
}
