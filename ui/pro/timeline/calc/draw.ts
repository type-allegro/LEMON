// The part of the tracks that is on screen, as boxes in pixels (docs/desktop.md section 12.5). Its
// work and its answer stay small at every scale (section 17): what is too narrow to see apart is
// drawn as one.
import { RANK, type Clip } from "./clips.ts";
import { eventIndex, firstIndex, type ClipKind, type Who } from "./events.ts";
import type { Lane } from "./model.ts";
import type { RowLane, TrackRow } from "./rows.ts";
import { xOf, type Scale } from "./scale.ts";

export interface DrawnClip {
  /** Stays the same while the picture moves, for the component's key. */
  id: string;
  kind: ClipKind;
  /** Whose colour it has; `other` for a clip over all lanes. */
  who: Who;
  x: number;
  top: number;
  width: number;
  height: number;
  /** Whether there is room for its word. */
  word: boolean;
  /** How the checks ended, null when that is not known or there is no room for the sign. */
  mark: "passed" | "failed" | null;
  /** It lies after the playhead: only its outline is drawn. */
  late: boolean;
  from: number;
  to: number;
}

export interface DrawnTick {
  /** The lane it stands in: its agent and its place in the track. */
  who: Who;
  top: number;
  height: number;
  x: number;
  /** The first event it stands for, and how many. */
  event: number;
  count: number;
  /** The place of the clip it stands on in `clips`, -1 for the bare line. */
  clip: number;
  late: boolean;
}

export interface DrawnTrack {
  key: string;
  clips: DrawnClip[];
  /** Of each lane, from the left to the right. */
  ticks: DrawnTick[];
}

export interface Seen {
  now: number;
  at?: number | null;
  /** The part of the tracks that is on screen, in pixels from the first one's top. */
  top: number;
  bottom: number;
  /** The width of each word in the language and the font of the window. */
  words: Readonly<Record<ClipKind, number>>;
  /** The most clips and ticks of the answer. */
  most?: number;
}

/** What the component keeps free between two clips, and how far a tick stands in its clip. */
const GAP_PX = 1.5;
const TICK_IN_PX = 2;
/** Clips below this width in one cell of the picture are one. */
const CELL_PX = 4;
/** Ticks have at least half of this between them, else they read as a bar. */
const TICK_CELL_PX = 6;
const MOST = 600;
const KINDS = Object.keys(RANK).length;
/** The room of the drafts: 9 px beside a word, 14 for the sign, 18 for the sign alone. */
const WORD_ROOM = 9;
const MARK_ROOM = 14;
const MARK_ALONE = 18;

/** The clips and ticks of the rows between `top` and `bottom`. */
export function drawn(rows: readonly TrackRow[], scale: Scale, seen: Seen): DrawnTrack[] {
  const { top, bottom, most = MOST } = seen;
  const first = firstIndex(rows.length, (i) => rows[i]!.top + rows[i]!.height > top);
  const visible: TrackRow[] = [];
  for (let i = first; i < rows.length && rows[i]!.top < bottom; i++) visible.push(rows[i]!);

  // Clips tell more than ticks, so they may take three quarters before they are drawn coarser.
  const parts = visible.map((row) => partsIn(row, scale, seen));
  let tracks: DrawnTrack[] = [];
  let clips = 0;
  for (let cell = CELL_PX; ; cell *= 2) {
    tracks = visible.map((row, i) => {
      const track: DrawnTrack = { key: row.key, clips: [], ticks: [] };
      for (const [place, own] of parts[i]!) laneIn(place, own, scale, seen, cell, track.clips);
      return track;
    });
    clips = tracks.reduce((sum, track) => sum + track.clips.length, 0);
    if (clips <= (most * 3) / 4 || cell > scale.width) break;
  }
  for (let cell = TICK_CELL_PX; ; cell *= 2) {
    let left = most - clips;
    visible.forEach((row, i) => {
      const track = tracks[i]!;
      track.ticks = left < 0 ? [] : ticksIn(row, scale, seen, cell, track.clips);
      left -= track.ticks.length;
    });
    if (left >= 0 || cell > scale.width) return tracks;
  }
}

/** A clip, or the part of one before or after the playhead, cut to what is drawn. */
interface Part {
  kind: ClipKind;
  rank: number;
  ok: boolean | null;
  from: number;
  to: number;
  /** It goes on. */
  open: boolean;
  late: boolean;
  /** The part behind the playhead of a clip that began before it: the word stands on the first. */
  rest: boolean;
}

/** The lanes of a row from the top, then the one over all of them, each with its parts. */
function partsIn(row: TrackRow, scale: Scale, seen: Seen): [RowLane, Part[]][] {
  const over = row.whole?.lane?.clips ?? [];
  const out: [RowLane, Part[]][] = [];
  for (const place of row.lanes)
    if (place.lane) out.push([place, partsOf(place.lane, over, scale, seen)]);
  if (row.whole?.lane) out.push([row.whole, partsOf(row.whole.lane, [], scale, seen)]);
  return out;
}

/** The parts on screen of a lane's clips, without the time that `over` covers. */
function partsOf(lane: Lane, over: readonly Clip[], scale: Scale, seen: Seen): Part[] {
  const { now, at = null } = seen;
  const { clips } = lane;
  const right = scale.from + scale.width * scale.perPx;
  const out: Part[] = [];
  const put = (clip: Clip, from: number, to: number, rest: boolean) => {
    if (at !== null && from < at && to > at) {
      put(clip, from, at, rest);
      put(clip, at, to, true);
      return;
    }
    const { kind, ok } = clip;
    const late = at !== null && from >= at;
    out.push({
      kind,
      rank: RANK[kind],
      ok,
      from,
      to,
      open: clip.to === Infinity,
      late,
      rest: late && rest,
    });
  };
  let cover = firstIndex(over.length, (i) => over[i]!.to > scale.from);
  for (
    let i = firstIndex(clips.length, (k) => clips[k]!.to >= scale.from);
    i < clips.length && clips[i]!.from <= right;
    i++
  ) {
    const clip = clips[i]!;
    const to = Math.max(Math.min(clip.to, now), clip.from);
    let from = clip.from;
    while (cover < over.length && over[cover]!.to <= from) cover++;
    let covered = false;
    for (let k = cover; k < over.length && over[k]!.from < to; k++) {
      if (over[k]!.from > from) put(clip, from, over[k]!.from, false);
      from = Math.max(from, over[k]!.to);
      covered = true;
    }
    // What is left of it behind a clip of the whole track may begin off the screen.
    if (from <= right && (from < to || (!covered && from === to))) put(clip, from, to, false);
  }
  return out;
}

/** Several clips that are too narrow to be seen apart. */
interface Crowd {
  cell: number;
  from: number;
  to: number;
  /** The time of each kind, by its rank. */
  time: Float64Array;
  late: boolean;
  best: Part;
  /** One sign cannot say how several checks ended. */
  several: boolean;
}

function laneIn(
  place: RowLane,
  parts: readonly Part[],
  scale: Scale,
  { now, words }: Seen,
  cell: number,
  out: DrawnClip[],
): void {
  let edge = 0;
  let crowd: Crowd | null = null;
  const put = (part: Part, from: number, x0: number, x1: number) => {
    const right = Math.max(x1, edge);
    let x = Math.max(x0, edge);
    if (waitsNow(part) && right - x < cell) {
      // What waits now is seen in any case: it takes its room from what lies before it.
      x = Math.max(Math.min(x, right - cell), 0);
      for (let last = out.at(-1); last?.who === place.who; last = out.at(-1)) {
        last.width = Math.min(last.width, x - GAP_PX - last.x);
        if (last.width >= 1) break;
        out.pop();
      }
    }
    const width = right - x - GAP_PX;
    if (width < 1) return;
    edge = right;
    const sign = part.kind === "check" && part.ok !== null;
    const word = !part.rest && width > words[part.kind] + WORD_ROOM + (sign ? MARK_ROOM : 0);
    const mark = sign && !part.rest && (word || width > MARK_ALONE);
    out.push({
      id: `${place.who}:${from}${part.rest ? ":rest" : ""}`,
      kind: part.kind,
      who: place.who,
      x,
      top: place.top,
      width,
      height: place.height,
      word,
      mark: mark ? (part.ok ? "passed" : "failed") : null,
      late: part.late,
      from,
      to: part.to,
    });
  };
  const flush = (limit = Infinity) => {
    if (!crowd) return;
    const x = xOf(scale, crowd.from);
    const right = Math.max(xOf(scale, crowd.to), Math.min(x + cell, limit));
    // Nothing reaches past now or the edge: what began just now is drawn before it.
    const back = Math.max(right - Math.max(Math.min(xOf(scale, now), scale.width), x), 0);
    const { best, from, to, several } = crowd;
    put({ ...best, to, ok: several ? null : best.ok }, from, x - back, right - back);
    crowd = null;
  };
  for (const part of parts) {
    const x0 = xOf(scale, part.from);
    const x1 = xOf(scale, part.to);
    if (x1 - x0 >= cell) {
      flush(Math.max(x0, edge + GAP_PX + 1));
      put(part, part.from, x0, Math.min(x1, scale.width));
      continue;
    }
    // Cells lie on the clock, not on the screen: a picture that moves does not flicker.
    const own = Math.floor(part.from / (cell * scale.perPx));
    if (!crowd || crowd.cell !== own || crowd.late !== part.late) {
      flush();
      const { from, to, late } = part;
      crowd = {
        cell: own,
        from,
        to,
        time: new Float64Array(KINDS),
        late,
        best: part,
        several: false,
      };
    } else crowd.several = true;
    crowd.to = Math.max(crowd.to, part.to);
    crowd.time[part.rank]! += part.to - part.from;
    if (wins(part, crowd.best, crowd.time)) crowd.best = part;
  }
  flush();
}

const waitsNow = (part: Part) => part.open && part.rank === RANK.wait;

/** Of a crowd that kind is drawn that took the most time, but what waits now is never hidden. */
function wins(a: Part, b: Part, time: Float64Array): boolean {
  if (waitsNow(a) || waitsNow(b)) return waitsNow(a);
  if (a.rank === b.rank) return false;
  const more = time[a.rank]! - time[b.rank]!;
  return more > 0 || (more === 0 && a.rank < b.rank);
}

function ticksIn(
  row: TrackRow,
  scale: Scale,
  seen: Seen,
  cell: number,
  clips: readonly DrawnClip[],
): DrawnTick[] {
  const { at = null } = seen;
  const out: DrawnTick[] = [];
  const size = cell * scale.perPx;
  const right = scale.from + scale.width * scale.perPx;
  for (const place of row.whole ? [...row.lanes, row.whole] : row.lanes) {
    if (!place.lane) continue;
    const { who, top, height } = place;
    const { events } = place.lane;
    let clip = clips.findIndex((known) => known.who === who);
    let last = -Infinity;
    let i = eventIndex(events, Math.floor(scale.from / size) * size);
    while (i < events.length && events[i]!.at <= right) {
      const event = events[i]!;
      const own = Math.floor(event.at / size);
      const next = nextAt(events, i, (own + 1) * size);
      let x = xOf(scale, event.at);
      // Too near to the tick of the cell before, a tick goes to the second half of its own cell.
      if (event.at - last < size / 2) x = Math.max(x, xOf(scale, (own + 0.5) * size));
      last = event.at;
      x += TICK_IN_PX;
      if (x >= 0 && x < scale.width) {
        while (clips[clip + 1]?.who === who && clips[clip + 1]!.x <= x) clip++;
        const under = clips[clip];
        const on = under !== undefined && under.x <= x && x < under.x + under.width;
        const late = at !== null && event.at >= at;
        out.push({
          who,
          top,
          height,
          x,
          event: event.id,
          count: next - i,
          clip: on ? clip : -1,
          late,
        });
      }
      i = next;
    }
  }
  return out;
}

/** The first event at `at` or later, looked for from `from` on: it is near as a rule. */
function nextAt(events: Lane["events"], from: number, at: number): number {
  let step = 1;
  while (from + step < events.length && events[from + step]!.at < at) step *= 2;
  const low = from + (step >> 1);
  const high = Math.min(from + step, events.length);
  return low + firstIndex(high - low, (i) => events[low + i]!.at >= at);
}
