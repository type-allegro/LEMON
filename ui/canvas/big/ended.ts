// Whether the conversation of the plan ended (docs/canvas-timeline.md section 12): then nothing of the
// plan moves or waits, and its map has neither a filter nor a small map.
import { useMemo } from "react";
import { followedOf } from "../../scene/followed.ts";
import { useData } from "../../state/data.ts";
import { useView } from "../../state/view.ts";

export function useHasEnded(): boolean {
  const project = useView((view) => view.project);
  const calls = useData((data) => data.calls);
  return useMemo(
    () => (followedOf(calls.filter((one) => one.project === project))?.ended ?? null) !== null,
    [calls, project],
  );
}
