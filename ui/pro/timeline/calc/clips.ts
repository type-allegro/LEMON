// The clips of one lane (docs/desktop.md section 12.5): stretches of work made of neighbouring events
// of one kind. Clips of a lane never overlap.
import type { AppEvent } from "../../../../shared/app.ts";
import { NEIGHBOUR_MS, clipKindOf, endOf, isCheck, type ClipKind, type Ends } from "./events.ts";

/** A stretch of work of one kind. */
export interface Clip {
  kind: ClipKind;
  from: number;
  /** `Infinity` while it goes on: it is drawn to now. */
  to: number;
  /** How a check or a merge ended; null for the other kinds, what goes on and what was not let through. */
  ok: boolean | null;
}

/**
 * The state of the work at the start of a stretch, from which it can be taken up again: an event
 * added at the end of a long lane must not cost the whole lane (section 17).
 */
export interface Resume {
  /** The event that starts the stretch, and the number of clips before it. */
  event: number;
  clip: number;
  /** The clips are laid up to here. */
  at: number;
  /** The stretches that may be seen from here on, and the one the last clip is a part of. */
  active: readonly Clip[];
  source: Clip | null;
  end: number;
}

export interface LaneClips {
  clips: readonly Clip[];
  resumes: readonly Resume[];
  /** The latest end of an event that makes a clip, `-Infinity` without one. */
  end: number;
}

/**
 * Which of two kinds is drawn when they happen at the same time, the smaller number: what waits for
 * the person, what brings a result, what changes files, what only lasts (a server that runs for
 * hours must not hide the edits), what looks. The ticks of the other stay.
 */
export const RANK: Readonly<Record<ClipKind, number>> = {
  wait: 0,
  merge: 1,
  check: 2,
  edit: 3,
  bench: 4,
  run: 5,
  plan: 6,
  read: 7,
};

/**
 * Reading, planning and editing are moments with the agent's thinking between them, so such a clip
 * reaches to the next one when that begins within 90 s. A command and a request have an end of
 * their own.
 */
const HOLDS: ReadonlySet<ClipKind> = new Set(["read", "plan", "edit"]);
/** A command that ends sooner is a look, such as a list of files: it parts no clip of these. */
const SHORT_MS = 10_000;

const NOTHING: LaneClips = { clips: [], resumes: [], end: -Infinity };
/** So many events lie between two places where the work can be taken up at least. */
const RESUME_EVERY = 64;

/**
 * The clips of `events`, which are in the order of time. With `old`, the answer for the lane as it
 * was, only what a change at `since` or later can touch is worked out again.
 */
export function clipsOf(
  events: readonly AppEvent[],
  ends: Ends,
  old: LaneClips = NOTHING,
  since = -Infinity,
): LaneClips {
  let keep = old.resumes.length;
  // With events gone, the last of them may lie behind the end of `events`. Whether a stretch began
  // there was decided by what came within 90 s.
  const sure = since - NEIGHBOUR_MS;
  while (keep > 0 && (events[old.resumes[keep - 1]!.event]?.at ?? Infinity) >= sure) keep--;
  const start = old.resumes[keep - 1];
  const resumes = old.resumes.slice(0, keep);
  const laid = new Laid(old.clips, start);

  let end = start?.end ?? -Infinity;
  let mark = start?.event ?? 0;
  /** The stretch that grows; nothing after the next one's start changes it. */
  let last: Clip | null = null;
  for (let i = mark; i < events.length; i++) {
    if (last) i = pastLooks(events, i, ends, last);
    const event = events[i]!;
    const kind = clipKindOf(event);
    if (kind === null) continue;
    const to = endOf(event, ends);
    const ok = isCheck(event) || kind === "merge" ? event.ok : null;
    const near = last !== null && event.at - last.to <= NEIGHBOUR_MS;
    // A check that failed beside one that passed stays a clip of its own: one clip can say one end.
    if (last && near && last.kind === kind && last.ok === ok) {
      if (to > last.to) last.to = to;
    } else {
      if (last) {
        if (near && HOLDS.has(last.kind) && last.to < event.at) last.to = event.at;
        laid.put(last);
        if (i - mark >= RESUME_EVERY) {
          resumes.push({ event: i, ...laid.state(), end });
          mark = i;
        }
      }
      last = { kind, from: event.at, to, ok };
    }
    if (to > end) end = to;
  }
  if (last) laid.put(last);
  laid.reach(Infinity);
  return { clips: laid.clips, resumes, end };
}

/**
 * An agent looks at other files between two edits and lists a folder between two reads. That does not
 * part the stretch `last`: when only looks lie before the next event of its kind, that event is the
 * answer, else the event `i` itself.
 */
function pastLooks(events: readonly AppEvent[], i: number, ends: Ends, last: Clip): number {
  if (!HOLDS.has(last.kind)) return i;
  let end = -Infinity;
  for (let k = i; k < events.length; k++) {
    const event = events[k]!;
    if (event.at - last.to > NEIGHBOUR_MS) return i;
    const kind = clipKindOf(event);
    if (kind === null) continue;
    if (kind === last.kind) return end <= event.at ? k : i;
    const to = endOf(event, ends);
    const looks = kind === "run" ? to - event.at < SHORT_MS : HOLDS.has(kind) && below(kind, last);
    if (!looks) return i;
    end = Math.max(end, to);
  }
  return i;
}
const below = (kind: ClipKind, last: Clip) => RANK[kind] > RANK[last.kind];

/** Whether `a` is drawn when both happen: by rank, and of one rank the one that began last. */
const above = (a: Clip, b: Clip) => (RANK[a.kind] - RANK[b.kind] || b.from - a.from) <= 0;

/** Clips laid side by side from stretches that come in the order of their start. */
class Laid {
  readonly clips: Clip[];
  #at: number;
  #active: readonly Clip[];
  #source: Clip | null;

  constructor(clips: readonly Clip[], start: Resume | undefined) {
    this.clips = clips.slice(0, start?.clip ?? 0);
    this.#at = start?.at ?? -Infinity;
    this.#active = start?.active ?? [];
    this.#source = start?.source ?? null;
    // The last clip has grown since in the old answer.
    if (this.#source) this.clips.push({ ...this.clips.pop()!, to: this.#at });
  }

  state(): Pick<Resume, "clip" | "at" | "active" | "source"> {
    const { clips } = this;
    return { clip: clips.length, at: this.#at, active: this.#active, source: this.#source };
  }

  put(stretch: Clip): void {
    this.reach(stretch.from);
    if (stretch.to === stretch.from) {
      // A moment has no length, but it parts what lies under it.
      if (this.#active.some((other) => RANK[other.kind] <= RANK[stretch.kind])) return;
      this.clips.push(stretch);
      this.#source = null;
      return;
    }
    // What another one covers to its end is never seen: a command that nobody ended costs nothing.
    if (this.#active.some((other) => !above(stretch, other) && other.to >= stretch.to)) return;
    this.#active = [
      ...this.#active.filter((other) => !above(stretch, other) || other.to > stretch.to),
      stretch,
    ];
  }

  /** Lays what is active up to the moment `at`. */
  reach(at: number): void {
    while (this.#active.length > 0 && this.#at < at) {
      const top = this.#active.reduce((best, other) => (above(other, best) ? other : best));
      const to = Math.min(top.to, at);
      if (this.#source === top) this.clips.at(-1)!.to = to;
      else this.clips.push({ ...top, from: this.#at, to });
      this.#source = top;
      this.#at = to;
      this.#active = this.#active.filter((other) => other.to > to);
    }
    if (this.#at < at) {
      this.#at = at;
      this.#source = null;
    }
  }
}

/** The clip that is drawn at the moment `at`, null when there is none. */
export function clipAt(clips: readonly Clip[], at: number): Clip | null {
  let low = 0;
  let high = clips.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (clips[middle]!.from > at) high = middle;
    else low = middle + 1;
  }
  const clip = clips[low - 1];
  return clip && clip.to > at ? clip : null;
}
