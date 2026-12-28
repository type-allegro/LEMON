// Which stretch of time is on screen and how it moves (docs/desktop.md section 12.5): the wheel
// zooms at the pointer, dragging moves, `Live` returns to now. Positions are pixels from the left
// edge of the tracks, behind their heads.

/** The stretch of time on screen. */
export interface Scale {
  width: number;
  /** Milliseconds in one pixel. */
  perPx: number;
  /** The time at the left edge. */
  from: number;
  /**
   * Where now stands while it is on screen: it keeps this place and the past moves to the left
   * under it. Null when now is not on screen; then the scale stands still.
   */
  live: number | null;
}

/** The shortest and the longest stretch the width can show. */
export const SHORTEST_MS = 10_000;
export const LONGEST_MS = 30 * 86_400_000;

/**
 * What the whole width holds at first when everything that happened is younger than that, in minutes.
 */
const FIRST_MINUTES = [5, 10, 20] as const;
/** The first event stands as far from the left edge as a word stands in its clip. */
const FIRST_PX = 6;

/** The scale of the drafts: 26 px a minute, in the narrow window 22. */
const START_PER_PX = 60_000 / 26;
export const NARROW_PER_PX = 60_000 / 22;
/** Now stands this part of the width from the right edge, and never so near that its time is cut. */
const AHEAD_PART = 0.093;
const AHEAD_PX = 36.6;
const nowPlace = (width: number) => width - Math.max(width * AHEAD_PART, AHEAD_PX);
/** So much of the time between the first event and now stays on screen when it is moved. */
const KEEP_PX = 40;

export const xOf = (scale: Scale, at: number): number => (at - scale.from) / scale.perPx;
export const timeAt = (scale: Scale, x: number): number => scale.from + x * scale.perPx;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const fitting = (perPx: number, width: number) =>
  clamp(perPx, SHORTEST_MS / width, LONGEST_MS / width);

function scaleOf(width: number, perPx: number, from: number, now: number): Scale {
  const x = (now - from) / perPx;
  return { width, perPx, from, live: x >= 0 && x <= width ? x : null };
}

/** The scale with now at its usual place. */
export function liveScale(width: number, now: number, perPx = START_PER_PX): Scale {
  const fit = fitting(perPx, width);
  return scaleOf(width, fit, now - nowPlace(width) * fit, now);
}

/**
 * The scale before a person zoomed or moved (section 12.5): the usual one, or the shortest of 5, 10
 * and 20 minutes that has room for everything since `first`. Null for `first` is a project without
 * events, or one whose first event is not known.
 */
export function firstScale(
  width: number,
  first: number | null,
  now: number,
  usual = START_PER_PX,
): Scale {
  const room = nowPlace(width) - FIRST_PX;
  const has = (perPx: number) => perPx < usual && first !== null && now - first <= room * perPx;
  const short = FIRST_MINUTES.map((minutes) => (minutes * 60_000) / width).find(has);
  return liveScale(width, now, short ?? usual);
}

/** The scale at the moment `now`: a live one has moved on. */
export const kept = (scale: Scale, now: number): Scale =>
  scale.live === null ? scale : { ...scale, from: now - scale.live * scale.perPx };

/** `Live`: now at its usual place again, with the same zoom. */
export const toLive = (scale: Scale, now: number): Scale =>
  liveScale(scale.width, now, scale.perPx);

/** The scale when an earlier time is left: it goes on where it stood while now has room there. */
export function resumed(scale: Scale, now: number): Scale {
  const live = xOf(scale, now);
  return live >= 0 && live <= nowPlace(scale.width) + 0.5 ? { ...scale, live } : toLive(scale, now);
}

/** The scale under a moment that runs to now: it stands where now stands, and the picture moves. */
export function following(scale: Scale, at: number): Scale {
  const over = xOf(scale, at) - nowPlace(scale.width);
  return over <= 0 ? scale : { ...scale, from: scale.from + over * scale.perPx };
}

/** Zooms by `factor` (2 shows twice as much time); the moment under `x` stays where it is. */
export function zoomBy(scale: Scale, x: number, factor: number, now: number): Scale {
  const { width, perPx, from } = kept(scale, now);
  const next = fitting(perPx * factor, width);
  return scaleOf(width, next, from + x * (perPx - next), now);
}

/** Where the zoom stands between the longest stretch (0) and the shortest (1), for the slider. */
export function zoomPart({ width, perPx }: Scale): number {
  const part = Math.log(LONGEST_MS / (perPx * width)) / Math.log(LONGEST_MS / SHORTEST_MS);
  return clamp(part, 0, 1);
}

/** The zoom at `part` of the slider; the moment under `x` stays where it is. */
export function zoomTo(scale: Scale, part: number, x: number, now: number): Scale {
  const span = LONGEST_MS * (SHORTEST_MS / LONGEST_MS) ** clamp(part, 0, 1);
  return zoomBy(scale, x, span / scale.width / scale.perPx, now);
}

/** Moves the picture by `px` to the right, as a hand that drags it; `first` is the first event. */
export function moveBy(scale: Scale, px: number, first: number, now: number): Scale {
  const { width, perPx, from } = kept(scale, now);
  const next = clamp(
    from - px * perPx,
    Math.min(first, now) - (width - KEEP_PX) * perPx,
    now - KEEP_PX * perPx,
  );
  return scaleOf(width, perPx, next, now);
}

/** Everything from the first event to now, at most the last 30 days. */
export function wholeScale(width: number, first: number, now: number): Scale {
  const place = nowPlace(width);
  return liveScale(width, now, Math.max(now - first, 0) / Math.max(place - FIRST_PX, 1));
}

/** The scale after the panel changed its width: the right edge stays with its moment. */
export function resized(scale: Scale, width: number, now: number): Scale {
  const { width: old, perPx, from } = kept(scale, now);
  const next = fitting(perPx, width);
  return scaleOf(width, next, from + old * perPx - width * next, now);
}

/** The scale moved just so far that the moment `at` is on screen, for the keys of the playhead. */
export function showing(scale: Scale, at: number, now: number): Scale {
  const live = kept(scale, now);
  const edge = Math.min(KEEP_PX, live.width / 2);
  const x = xOf(live, at);
  const to = clamp(x, edge, live.width - edge);
  if (x >= 0 && x <= live.width) return live;
  return scaleOf(live.width, live.perPx, live.from + (x - to) * live.perPx, now);
}
