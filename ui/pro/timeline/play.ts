// `Play from here` (docs/desktop.md section 12.9): the line of time runs from the earlier time that
// is shown to now, and there everything is live again.
import { useEffect } from "react";
import { useRecorded } from "../data/recorded.ts";
import { play, playTo, showAt, usePro } from "../state.ts";
import { playback, playedAt } from "./calc/index.ts";
import { currentMoment, isStill } from "./moment.ts";

/** With reduced motion the line does not glide: it goes on once in this time. */
const STILL_MS = 1000;

export function usePlay(): void {
  const playing = usePro((pro) => pro.playing);
  useEffect(() => {
    const { at } = usePro.getState();
    if (!playing || at === null) return;
    const run = playback(useRecorded.getState().model.events, at, currentMoment());
    const each = isStill() ? STILL_MS : 0;
    let began: number | null = null;
    let frame = requestAnimationFrame(next);
    function next(time: number) {
      began ??= time;
      const elapsed = time - began;
      const to = playedAt(run, each ? Math.floor(elapsed / each) * each : elapsed);
      if (to === null) return showAt(null);
      if (Math.round(to) !== usePro.getState().at) playTo(Math.round(to));
      frame = requestAnimationFrame(next);
    }
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  // Without the timeline on the screen nothing runs.
  useEffect(() => () => play(false), []);
}
