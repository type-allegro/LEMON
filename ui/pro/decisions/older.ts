import type { Plan } from "../../../shared/plan.ts";

/** The plans that were replaced or finished besides the current one, the newest first. */
export const earlierOf = (plans: readonly Plan[], current: string | null): Plan[] =>
  plans
    .filter(({ id, state }) => id !== current && (state === "done" || state === "replaced"))
    .sort((a, b) => b.updated - a.updated || b.number - a.number);
