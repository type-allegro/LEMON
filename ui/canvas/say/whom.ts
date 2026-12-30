// The conversation that the canvas names and that a message goes to (docs/inside.md section 3).
import type { Call } from "../../../shared/app.ts";
import { followedOf } from "../../scene/followed.ts";

export interface Whom {
  /** Null while the project has none. */
  call: Call | null;
  /** What the person can choose among: those that live, and the one that is shown. */
  others: readonly Call[];
}

/** The one called last, of those that live as long as there are any. */
function newestOf(calls: readonly Call[]): Call | null {
  const live = calls.filter(({ ended }) => ended === null);
  return (live.length > 0 ? live : calls).reduce<Call | null>(
    (a, b) => (a && a.called >= b.called ? a : b),
    null,
  );
}

/**
 * `calls` are those of the project. The one the person chose, else the one the canvas follows; where
 * all work was started in the app, the newest of it.
 */
export function whomOf(calls: readonly Call[], chosen: string | null): Whom {
  const call = calls.find(({ id }) => id === chosen) ?? followedOf(calls) ?? newestOf(calls);
  const others = calls
    .filter((one) => one === call || one.ended === null)
    .toSorted((a, b) => a.called - b.called);
  return { call, others };
}
