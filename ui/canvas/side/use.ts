// What stands beside the plan, for the panel and for the list of a narrow window.
import { useMemo } from "react";
import type { AppRequest, Call } from "../../../shared/app.ts";
import type { PlanChanged } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { openRequests, useData } from "../../state/data.ts";
import { useView } from "../../state/view.ts";
import { isAnswerable } from "../../common/asks/order.ts";
import { aloneOf } from "../../cards/order.ts";
import { useConnected } from "../../where/use.ts";
import { useNews } from "./news.ts";
import { endedOf } from "./ended.ts";
import { useAway } from "./heard.ts";

export interface Beside {
  /** The requests that wait: those of the project on screen and those of the others, the oldest first. */
  mine: readonly AppRequest[];
  others: readonly AppRequest[];
  /** What went wrong. */
  away: boolean;
  ended: Call | null;
  changed: PlanChanged | null;
}

const NOBODY: readonly never[] = [];

export function useBeside(): Beside {
  const project = useView((view) => view.project);
  const open = useData(openRequests);
  const [mine, others] = useMemo(
    () => [
      open.filter((request) => request.project === project),
      open.filter((request) => request.project !== project),
    ],
    [open, project],
  );
  const calls = useData((data) => data.calls);
  const steps = useScene("waits", (scene) => scene?.steps ?? NOBODY);
  const ended = useMemo(
    () =>
      endedOf(
        calls.filter((call) => call.project === project),
        steps,
      ),
    [calls, project, steps],
  );
  return { mine, others, away: useAway(), ended, changed: useNews() };
}

/**
 * Goes from the request that is open to the one before or after it, and round at the ends. One of a
 * computer that is away is not counted and nothing goes to it: it only stays open where it was
 * (docs/canvas-timeline.md section 15.1).
 */
export function useTurns(mine: readonly AppRequest[]) {
  const chosen = useView((view) => view.request);
  const waiting = useConnected(mine);
  const all = waiting.filter(isAnswerable);
  const open = aloneOf(mine.filter(isAnswerable), all, chosen);
  const at = all.findIndex(({ id }) => id === open?.id);
  const turn = (by: 1 | -1): string | null => {
    // From one that is none of them the next is the first, and the one before is the last.
    const from = at < 0 && by < 0 ? 0 : at;
    const next = all[(from + by + all.length) % all.length];
    if (!next) return null;
    useView.getState().openRequest(next.id);
    return next.id;
  };
  return {
    ...{ all, open, turn },
    /** How many wait. */
    count: waiting.length,
    /** Which of them is open: `2 / 3`, or how many there are while the open one is none of them. */
    place: at < 0 ? String(all.length) : `${at + 1} / ${all.length}`,
  };
}
