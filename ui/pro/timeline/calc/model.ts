// The tracks of the timeline, made of the recorded events (docs/desktop.md section 12.5). A model is
// never changed: `add` answers a new one in which every track that the new events do not touch is
// the same object, so that a component draws only what changed (section 17).
import type { AppEvent, Call } from "../../../../shared/app.ts";
import type { Plan } from "../../../../shared/plan.ts";
import { clipsOf, type LaneClips } from "./clips.ts";
import {
  byId,
  byTime,
  endsOf,
  firstIndex,
  taskOf,
  trackKeyOf,
  whoOf,
  type Ends,
  type TrackKind,
  type Who,
} from "./events.ts";

/** What one agent did in a track. */
export interface Lane extends LaneClips {
  /** `other` for the lane of the track as a whole. */
  who: Who;
  /** Every event of the lane in the order of time: its ticks. */
  events: readonly AppEvent[];
}

export interface Track {
  /** `step:<id>`, `prompt:<event>`, `call:<conversation>` or `own`. */
  key: string;
  kind: TrackKind;
  /** The step, the event of the prompt or the conversation; empty for `own`. */
  id: string;
  /** One for each agent, in the order in which they came. */
  lanes: readonly Lane[];
  /**
   * What belongs to no single agent of the task, such as LEMON's merge of two copies and the wait
   * after it. It is drawn over all lanes.
   */
  whole: Lane | null;
  first: number;
  /** When the last of it ended, `Infinity` while something goes on. */
  last: number;
}

/**
 * The events in the order of their IDs. The newest ones stand apart, so that one more does not copy
 * all of a long project (section 17). Where the parts meet follows from the newest ID alone, however
 * the events came.
 */
export interface ById {
  old: readonly AppEvent[];
  latest: readonly AppEvent[];
}
/** At most so many events stand in the part of the newest. */
const APART = 1024;

export interface Timeline {
  /** In the order of time. */
  events: readonly AppEvent[];
  ids: ById;
  /** In the order of their keys; `rowsOf` gives the order on screen. */
  tracks: readonly Track[];
  plan: Plan | null;
  calls: readonly Call[];
}

/**
 * What is worked out of a model once and looked up after that. A model never changes, so the answer
 * stays right, and it goes with the model.
 */
export function onceOf<M extends object, T extends {} | null>(
  of: (model: M) => T,
): (model: M) => T {
  const known = new WeakMap<M, T>();
  return (model) => {
    let answer = known.get(model);
    if (answer === undefined) known.set(model, (answer = of(model)));
    return answer;
  };
}

/** An event that leaves a lane (`gone`), comes into it (`put`), or both. */
interface Move {
  key: string;
  who: Who;
  gone: AppEvent | null;
  put: AppEvent | null;
}

type Order = (a: AppEvent, b: AppEvent) => number;

const stepsOf = (plan: Plan | null): ReadonlySet<string> =>
  new Set(plan?.steps.map((step) => step.id));

const laneOf = (event: AppEvent): Who => {
  const who = whoOf(event);
  return who === "person" && (event.step !== null || event.prompt !== null) ? "other" : who;
};

/** The model of all `events`, in any order. */
export function build(
  events: readonly AppEvent[],
  plan: Plan | null,
  calls: readonly Call[],
): Timeline {
  return add({ events: [], ids: { old: [], latest: [] }, tracks: [], plan, calls }, events);
}

/** The event with this ID, null when it was not read. */
export function eventOf(model: Timeline, id: number): AppEvent | null {
  const { old, latest } = model.ids;
  const ids = latest[0] && id >= latest[0].id ? latest : old;
  const event = ids[firstIndex(ids.length, (i) => ids[i]!.id >= id)];
  return event?.id === id ? event : null;
}

/** The track with this key. */
export function trackOf(model: Timeline, key: string): Track | null {
  const { tracks } = model;
  const track = tracks[firstIndex(tracks.length, (i) => tracks[i]!.key >= key)];
  return track?.key === key ? track : null;
}

/**
 * The model with `events` too. One that is there already, such as a command that has ended since,
 * takes the place of the old one.
 */
export function add(model: Timeline, events: readonly AppEvent[]): Timeline {
  if (events.length === 0) return model;
  const newest = [...new Map(events.map((event) => [event.id, event])).values()];
  const steps = stepsOf(model.plan);
  const moves: Move[] = [];
  const gone: AppEvent[] = [];
  const place = (event: AppEvent, how: "gone" | "put") => {
    const key = trackKeyOf(event, steps);
    if (key === null) return;
    moves.push({ key, who: laneOf(event), gone: null, put: null, [how]: event });
  };
  for (const event of newest) {
    const old = eventOf(model, event.id);
    if (old) {
      gone.push(old);
      place(old, "gone");
    }
    place(event, "put");
  }
  return {
    ...model,
    events: merge(model.events, gone, newest, byTime),
    ids: idsWith(model.ids, gone, newest),
    tracks: moved(model.tracks, moves, endsOf(model.calls)),
  };
}

/**
 * The model with another state of the plan. The tracks stay the same objects unless steps came or
 * went: then the work of those steps finds its track anew.
 */
export function withPlan(model: Timeline, plan: Plan | null): Timeline {
  const old = stepsOf(model.plan);
  const steps = stepsOf(plan);
  const changed = [...old, ...steps].some((id) => old.has(id) !== steps.has(id));
  if (!changed) return { ...model, plan };
  const moves: Move[] = [];
  for (const event of model.events) {
    if (event.step === null || old.has(event.step) === steps.has(event.step)) continue;
    const who = laneOf(event);
    const from = trackKeyOf(event, old);
    const to = trackKeyOf(event, steps);
    if (from !== null) moves.push({ key: from, who, gone: event, put: null });
    if (to !== null) moves.push({ key: to, who, gone: null, put: event });
  }
  return { ...model, plan, tracks: moved(model.tracks, moves, endsOf(model.calls)) };
}

/** The model with the calls as they are now: the end of a conversation ends what went on in it. */
export function withCalls(model: Timeline, calls: readonly Call[]): Timeline {
  const old = endsOf(model.calls);
  const ends = endsOf(calls);
  const changed = new Set(
    [...old.keys(), ...ends.keys()].filter((call) => old.get(call) !== ends.get(call)),
  );
  if (changed.size === 0) return { ...model, calls };
  const steps = stepsOf(model.plan);
  const moves: Move[] = [];
  for (const event of model.events) {
    if (event.until !== null || event.call === null || !changed.has(event.call)) continue;
    const key = trackKeyOf(event, steps);
    if (key !== null) moves.push({ key, who: laneOf(event), gone: event, put: event });
  }
  return { ...model, calls, tracks: moved(model.tracks, moves, ends) };
}

/** The same with `put`, some of which take the place of `gone`. */
function idsWith({ old, latest }: ById, gone: readonly AppEvent[], put: readonly AppEvent[]): ById {
  const newest = put.reduce((most, { id }) => Math.max(most, id), latest.at(-1)?.id ?? 0);
  const from = newest - (newest % APART);
  const isOld = ({ id }: AppEvent) => id < from;
  const isLatest = (event: AppEvent) => !isOld(event);
  const passed = firstIndex(latest.length, (i) => isLatest(latest[i]!));
  const older = put.filter(isOld);
  return {
    old:
      passed === 0 && older.length === 0
        ? old
        : merge(old.concat(latest.slice(0, passed)), gone.filter(isOld), older, byId),
    latest: merge(latest.slice(passed), gone.filter(isLatest), put.filter(isLatest), byId),
  };
}

/** `base` without `gone` and with `put`, in `order`. What comes before the first change is copied. */
function merge(
  base: readonly AppEvent[],
  gone: readonly AppEvent[],
  put: readonly AppEvent[],
  order: Order,
): AppEvent[] {
  const more = [...put].sort(order);
  const least = [more[0], ...gone].reduce((a, b) =>
    a && b ? (order(b, a) < 0 ? b : a) : (a ?? b),
  );
  if (!least) return base.slice();
  const from = firstIndex(base.length, (i) => order(base[i]!, least) >= 0);
  if (gone.length === 0 && from === base.length) return base.concat(more);
  const rest: AppEvent[] = [];
  const without = new Set(gone.map((event) => event.id));
  for (let i = from, next = 0; i < base.length || next < more.length;) {
    const old = base[i];
    if (old && without.has(old.id)) i++;
    else if (old && (next === more.length || order(old, more[next]!) < 0)) {
      rest.push(old);
      i++;
    } else rest.push(more[next++]!);
  }
  // Made in its whole length at once: an array that grows behind a long copy is copied again, and a
  // command that ends comes here each time (section 17).
  const there = base.length - from;
  const out =
    rest.length > there ? base.concat(rest.slice(there)) : base.slice(0, from + rest.length);
  for (let i = 0; i < Math.min(there, rest.length); i++) out[from + i] = rest[i]!;
  return out;
}

function moved(tracks: readonly Track[], moves: readonly Move[], ends: Ends): readonly Track[] {
  if (moves.length === 0) return tracks;
  const byTrack = new Map<string, Map<Who, Move[]>>();
  for (const move of moves) {
    let lanes = byTrack.get(move.key);
    if (!lanes) byTrack.set(move.key, (lanes = new Map()));
    const list = lanes.get(move.who);
    if (list) list.push(move);
    else lanes.set(move.who, [move]);
  }
  const all = new Map(tracks.map((track) => [track.key, track]));
  let keys = false;
  for (const [key, lanes] of byTrack) {
    const old = all.get(key);
    const track = trackWith(key, old, lanes, ends);
    if (track) all.set(key, track);
    else all.delete(key);
    keys ||= !old || !track;
  }
  const next = [...all.values()];
  return keys ? next.sort((a, b) => (a.key < b.key ? -1 : 1)) : next;
}

function trackWith(
  key: string,
  old: Track | undefined,
  changes: ReadonlyMap<Who, readonly Move[]>,
  ends: Ends,
): Track | null {
  const lanes = new Map<Who, Lane>();
  for (const lane of old ? [...old.lanes, ...(old.whole ? [old.whole] : [])] : [])
    lanes.set(lane.who, lane);
  for (const [who, moves] of changes) {
    const lane = laneWith(who, lanes.get(who), moves, ends);
    if (lane) lanes.set(who, lane);
    else lanes.delete(who);
  }
  if (lanes.size === 0) return null;
  const every = [...lanes.values()];
  return {
    key,
    ...taskOf(key),
    lanes: every
      .filter((lane) => lane.who !== "other")
      .sort((a, b) => byTime(a.events[0]!, b.events[0]!)),
    whole: lanes.get("other") ?? null,
    first: Math.min(...every.map((lane) => lane.events[0]!.at)),
    last: Math.max(...every.map((lane) => Math.max(lane.end, lane.events.at(-1)!.at))),
  };
}

function laneWith(
  who: Who,
  old: Lane | undefined,
  moves: readonly Move[],
  ends: Ends,
): Lane | null {
  const gone = moves.flatMap((move) => move.gone ?? []);
  const put = moves.flatMap((move) => move.put ?? []);
  const events = merge(old?.events ?? [], gone, put, byTime);
  if (events.length === 0) return null;
  let since = Infinity;
  for (const event of gone) since = Math.min(since, event.at);
  for (const event of put) since = Math.min(since, event.at);
  return { who, events, ...clipsOf(events, ends, old, since) };
}
