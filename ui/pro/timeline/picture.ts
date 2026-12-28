// What stands on screen, measured from a moment that stays while the picture moves (docs/desktop.md
// sections 12.5 and 17). Time that passes and a hand that drags then move the ground under the clips
// and leave the clips as they are: only a lane in which something changed is drawn again.
import {
  xOf,
  type ClipKind,
  type DrawnClip,
  type DrawnTick,
  type DrawnTrack,
  type Scale,
  type TrackRow,
  type Who,
} from "./calc/index.ts";

export interface ClipPicture extends Pick<
  DrawnClip,
  "id" | "kind" | "top" | "height" | "word" | "mark" | "late" | "from"
> {
  /** In pixels from the origin. Null at the left edge of the picture: it began before. */
  left: number | null;
  /** Null at now: it goes on. */
  right: number | null;
  /** One of several lanes, which are lower. */
  low: boolean;
}

export interface TickPicture extends Pick<DrawnTick, "event" | "count" | "late"> {
  left: number;
  top: number;
  low: boolean;
  /** The kind of the clip it stands on, null on the bare line. */
  on: ClipKind | null;
  /** That clip has the full colour of its agent. */
  strong: boolean;
}

export interface LanePicture {
  who: Who;
  clips: ClipPicture[];
  ticks: TickPicture[];
}

/** The space between two clips, as in Timeline.css. */
const GAP_PX = 1.5;
/**
 * A picture is measured from one of the moments that lie so far apart. The browser counts places in
 * 64ths of a pixel, and with larger numbers it would round them.
 */
const ORIGIN_PX = 100_000;
/** Below this height a clip is one of several lanes. */
const LOW_PX = 24;
/** What is moved by less looks the same. */
const NEAR_PX = 0.05;

/** The moment from which the places are counted. It is the same one while the picture moves. */
export const originOf = ({ from, perPx }: Scale): number =>
  Math.floor(from / (ORIGIN_PX * perPx)) * ORIGIN_PX * perPx;

/** How far the left edge of the picture is from the origin. */
export const awayOf = (scale: Scale): number => (scale.from - originOf(scale)) / scale.perPx;

/** What changes files or brings numbers has the full colour, what looks and thinks a quiet one. */
export const isStrong = (kind: ClipKind): boolean =>
  kind === "edit" || kind === "run" || kind === "bench";

/** The lanes of a row from the top, then the one over all of them. */
export function lanesOf(
  row: TrackRow,
  { clips, ticks }: DrawnTrack,
  scale: Scale,
  now: number,
): LanePicture[] {
  const away = awayOf(scale);
  const nowAt = xOf(scale, now);
  const clipOf = (clip: DrawnClip): ClipPicture => {
    const { id, kind, x, width, top, height, word, mark, late, from, to } = clip;
    const right = x + width + GAP_PX;
    return {
      ...{ id, kind, top, height, word, mark, late, from },
      left: x === 0 && xOf(scale, from) < 0 ? null : x + away,
      right: to === now && Math.abs(right - nowAt) < NEAR_PX ? null : right + away,
      low: height < LOW_PX,
    };
  };
  const tickOf = ({ event, count, late, x, top, height, clip }: DrawnTick): TickPicture => {
    const on = clips[clip]?.kind ?? null;
    const low = height < LOW_PX;
    return {
      ...{ event, count, late, low, on },
      left: x + away,
      top: top + height - (low ? 4 : 7),
      strong: on !== null && isStrong(on),
    };
  };
  return [...row.lanes, ...(row.whole ? [row.whole] : [])].flatMap(({ who, lane }) =>
    lane === null
      ? []
      : [
          {
            who,
            clips: clips.filter((clip) => clip.who === who).map(clipOf),
            // What waits is one long moment: the drafts have no tick on it.
            ticks: ticks
              .filter((tick) => tick.who === who && clips[tick.clip]?.kind !== "wait")
              .map(tickOf),
          },
        ],
  );
}

/** Whether two pictures look the same: numbers may differ by what nobody sees. */
export function near(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < NEAR_PX;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const names = Object.keys(a) as (keyof typeof a)[];
  return (
    names.length === Object.keys(b).length &&
    names.every((name) => name in b && near(a[name], b[name]))
  );
}
