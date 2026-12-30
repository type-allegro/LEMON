// The whole time in small, for the wide timeline (SPEC.md 8.3): everything from the start to the
// expected end, with a frame round what the board shows. A press brings its moment to the middle.
import { useMemo, useRef, type PointerEvent } from "react";
import { useState } from "react";
import { names } from "../../base/names.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useSize } from "../../lite/work.ts";
import { rowsByFeature, type Clips } from "../../scene/clips.ts";
import type { Scene } from "../../scene/types.ts";
import { useClips, useScene } from "../../scene/use.ts";
import { isAway as isPlaceAway } from "../../where/index.ts";
import { useTimeline } from "../state.ts";
import type { Group } from "./pieces.ts";
import { centred, wholeEnd } from "./seen.ts";
import { useKnown, useTimes, type Known } from "./times.ts";
import { isShown, useGroups } from "./useGroups.ts";
import { clock } from "./words.ts";
import "./board.css";

/** From one row to the next, what is free between two features, and where the rows begin. */
const ROW = 9;
const GAP = 4;
const TOP = 20;
/** Many rows are lower, so that all of them have this height at most. */
const MOST = 100;
/** The frame goes so far above and below the rows. */
const FRAME = { top: 11, more: 12 };
const BELOW = 14;

/** It is as wide as its place, and as high as its rows. */
export function Over() {
  const known = useKnown();
  const scene = useScene("events");
  const clips = useClips();
  useLanguage();
  if (!known || !scene || !clips) return null;
  return <Drawn {...{ known, scene, clips }} />;
}

function Drawn({ known, scene, clips }: { known: Known; scene: Scene; clips: Clips }) {
  const [box, setBox] = useState<HTMLElement | null>(null);
  const width = useSize(box)?.width ?? 0;
  const { features } = scene;
  const rows = useMemo(() => rowsByFeature(clips, scene), [clips, features]); // as in Board.tsx
  const all = useGroups(rows, scene);
  // The features alone: work on no step has its rows on the board, and there can be many.
  const groups = useMemo(() => {
    const own = all.filter(({ call }) => call === null);
    return own.length > 0 ? own : all;
  }, [all]);
  const held = useRef(false);

  const times = useTimes(known);
  const { start, now, end, heard, isAway, at, line, seen, span } = times;
  const isPast = at !== null;
  const last = wholeEnd(times);
  const perMs = width / Math.max(1, last - start);
  const placeOf = (time: number) => Math.min(width, Math.max(0, (time - start) * perMs));
  const far = isPast || end === null ? now : Math.max(end, now);

  const go = (event: PointerEvent<HTMLElement>) => {
    const time = start + (event.clientX - event.currentTarget.getBoundingClientRect().left) / perMs;
    useTimeline.getState().set({ from: centred(times, time, span) });
  };
  const [left, right] = [placeOf(seen.from), placeOf(seen.to)];
  const whole = groups.reduce((sum, { lanes }) => sum + lanes.length * ROW + GAP, 0);
  const share = Math.min(1, MOST / whole);
  const height = whole * share;
  return (
    <div
      className="tl-over"
      ref={setBox}
      style={{ height: TOP + height + BELOW }}
      role="img"
      aria-label={t("board.whole")}
      onPointerDown={(event) => {
        if (event.button !== 0 || width === 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        held.current = true;
        go(event);
      }}
      onPointerMove={(event) => held.current && go(event)}
      onPointerUp={() => (held.current = false)}
      onPointerCancel={() => (held.current = false)}
    >
      {width > 0 && (
        <>
          <Bars {...{ groups, share, start, perMs, heard, isPast, isAway }} />
          <div
            className="tl-over-seen"
            style={{ left, top: FRAME.top, width: right - left, height: height + FRAME.more }}
          />
          <i
            className="tl-over-line"
            style={{ left: placeOf(line), top: FRAME.top, height: height + FRAME.more }}
          />
          <span style={{ left: 0 }}>{clock(start)}</span>
          <span className="tl-over-end" style={{ left: placeOf(far) }}>
            {clock(far)}
          </span>
        </>
      )}
    </div>
  );
}

/** A picture of what was done: it changes each second at most, not while the board is moved. */
function Bars({
  groups,
  share,
  start,
  perMs,
  heard,
  isPast,
  isAway,
}: {
  groups: readonly Group[];
  share: number;
  start: number;
  perMs: number;
  heard: number;
  isPast: boolean;
  isAway: boolean;
}) {
  return useMemo(() => {
    let top = TOP;
    const all = groups.flatMap(({ id, lanes }) => {
      const bars = lanes.flatMap(({ id: lane, pieces }) => {
        const y = top;
        top += ROW * share;
        // Bars that would lie on the last one are left out: a day has thousands of them.
        let drawn = -1;
        return pieces.flatMap((piece) => {
          const { look, agent, faint, from, to, place = null } = piece;
          if (look === "end" || !isShown(piece, isPast, isAway)) return [];
          const left = Math.max(0, (from - start) * perMs);
          const right = ((to ?? heard) - start) * perMs;
          if (right < 0 || right <= drawn) return [];
          drawn = Math.max(right, left + 1);
          return [
            <i
              key={`${id}|${lane}|${piece.id}`}
              className={names(
                "tl-ovbar",
                `tl-ovbar-${look}`,
                isPlaceAway(place) ? "tl-ovbar-mute" : agent && `kit-of-${agent}`,
                faint && "tl-ovbar-faint",
              )}
              style={{ left, top: y, width: Math.max(2, right - left - 1), height: 7 * share }}
            />,
          ];
        });
      });
      top += GAP * share;
      return bars;
    });
    return <>{all}</>;
  }, [groups, share, start, perMs, heard, isPast, isAway]);
}
