// The project as it was at the time the playhead stands at (docs/desktop.md section 12.9). It is told
// once for everybody who shows a part of it.
import { useSyncExternalStore } from "react";
import { usePro } from "../state.ts";
import { pastAt, type Past, type Timeline } from "../timeline/calc/index.ts";
import { useRecorded } from "./recorded.ts";

let last: { model: Timeline; past: Past } | null = null;

function pastOf(model: Timeline, at: number): Past {
  if (last?.model !== model || last.past.at !== at) last = { model, past: pastAt(model, at) };
  return last.past;
}

function onMoment(tell: () => void): () => void {
  const stops = [usePro.subscribe(tell), useRecorded.subscribe(tell)];
  return () => stops.forEach((stop) => stop());
}

/**
 * What `of` says of that time, null while now is shown. The playhead passes a moment in each picture
 * (section 17), and who asks here is drawn again only when the answer is another one: `of` gives the
 * same object for the same answer.
 */
export const usePastOf = <T>(of: (past: Past, model: Timeline) => T): T | null =>
  useSyncExternalStore(onMoment, () => {
    const { at } = usePro.getState();
    const { model } = useRecorded.getState();
    return at === null ? null : of(pastOf(model, at), model);
  });

/** Null while now is shown. */
export const usePast = (): Past | null => usePastOf((past) => past);
