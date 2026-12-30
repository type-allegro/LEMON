// Why the end of the plan moved (docs/canvas-timeline.md section 4): the end as it was expected at the
// moments since the plan began, 15 s apart, and each move of it with one cause.
import type { Plan } from "../../shared/plan.ts";
import { onceOf } from "../pro/timeline/calc/index.ts";
import { forecast, MINUTE, waitedFor, type Known } from "./forecast.ts";
import { beganAt, knownThen, turnsOf, waitsOf, type Told } from "./then.ts";
import type { Expected, Forecast } from "./types.ts";

/** The moments are so far apart. */
export const APART_MS = MINUTE / 4;
/** A shorter move is not listed: the end is told to the minute. */
export const LEAST_MS = 0.45 * MINUTE;
/** Moves with less time between them are one. */
export const NEAR_MS = MINUTE / 2;

/**
 * Why the end moved: a step began late, took longer than expected, the plan changed, a request waited
 * for the person, a step had stopped, work went faster, a change was undone.
 */
export type MoveCause = "late" | "over" | "plan" | "waited" | "stopped" | "faster" | "undone";

export interface Move {
  cause: MoveCause;
  /** The step it is about. Of a change of the plan the first one it added, else the first it changed. */
  step: string | null;
  from: number;
  to: number;
  /** By how much, less than 0 for an earlier end. */
  by: number;
  /** The end after it. */
  end: number;
}

export interface Drift {
  /** The end at the first moment that had one, and at the last. */
  first: number | null;
  last: number | null;
  /**
   * The moments at which the way of the end turns; between two of them it goes straight. `end` is null
   * where the plan had none.
   */
  ends: readonly { at: number; end: number | null }[];
  moves: readonly Move[];
  /** How long steps waited for the person in all, two at once counted once. */
  waited: number;
}

const NOTHING: Drift = { first: null, last: null, ends: [], moves: [], waited: 0 };

interface Moment {
  at: number;
  known: Known;
  told: Forecast;
}

/** The ends since the plan began, up to `at`. */
export function driftOf(told: Told, at: number): Drift {
  const { plan } = told;
  if (!plan) return NOTHING;
  const waits = waitsOf(told);
  const began = beganAt(plan, waits).at;
  if (began > at) return NOTHING;
  const moments = momentsOf(told, plan, began, at);
  const moves: Move[] = [];
  /** The last moment that had an end. */
  let last: Moment | null = null;
  let before: Moment | null = null;
  for (const now of moments) {
    if (now.told.at !== null) {
      const by = last === null ? 0 : now.told.at - last.told.at!;
      if (last !== null && before !== null && Math.abs(by) >= 1)
        moves.push({
          ...causeOf(told, last, before, now, by),
          ...{ from: last.at, to: now.at, by, end: now.told.at },
        });
      last = now;
    }
    before = now;
  }
  const count = waits.filter(({ step }) => step !== null);
  return {
    first: moments.find((one) => one.told.at !== null)?.told.at ?? null,
    last: moments.at(-1)?.told.at ?? null,
    ends: turnsIn(moments),
    moves: joined(moves),
    waited: waitedFor(count, began, at),
  };
}

/** The moments that were worked out of one answer of the host. The next look 15 s later needs them too. */
const lookedAt = onceOf((_told: Told) => new Map<number, Moment>());

/**
 * The moments at which something changes. Between two facts the end stands still or goes with the time,
 * so a stretch in which it does either from one side to the other needs no moment within.
 */
function momentsOf(told: Told, plan: Plan, began: number, at: number): Moment[] {
  const then = knownThen(told, plan);
  const count = Math.floor((at - began) / APART_MS);
  const known = lookedAt(told);
  const look = (index: number): Moment => {
    let moment = known.get(index);
    if (!moment) {
      const when = then(began + index * APART_MS);
      moment = { at: when.at, known: when, told: forecast(when) };
      known.set(index, moment);
    }
    return moment;
  };
  const isStraight = (a: Moment, b: Moment): boolean => {
    if (a.told.at === null || b.told.at === null)
      return a.told.at === b.told.at && a.told.none!.step === b.told.none!.step;
    const by = b.told.at - a.told.at;
    return isNear(by, 0) || isNear(by, b.at - a.at);
  };
  const between = (a: number, b: number): void => {
    if (b - a < 2 || isStraight(look(a), look(b))) return;
    const middle = (a + b) >> 1;
    between(a, middle);
    look(middle);
    between(middle, b);
  };
  // The last moment before each fact and the first that knows of it.
  const facts = turnsOf(told, plan)
    .filter((one) => one > began && one <= at)
    .map((one) => Math.ceil((one - began) / APART_MS))
    .filter((index) => index <= count);
  const stops = [...new Set([0, ...facts.flatMap((index) => [index - 1, index]), count])].sort(
    (a, b) => a - b,
  );
  stops.forEach((stop, i) => {
    look(stop);
    if (i > 0) between(stops[i - 1]!, stop);
  });
  return [...known.values()].filter((one) => one.at <= at).sort((a, b) => a.at - b.at);
}

/** A time worked out of a pace is no whole number. */
const isNear = (a: number, b: number): boolean => Math.abs(a - b) < 1;

/** Without the moments that lie on the way from the one before to the one after. */
function turnsIn(moments: readonly Moment[]): { at: number; end: number | null }[] {
  const ends: { at: number; end: number | null }[] = [];
  for (const { at, told } of moments) {
    const [a, b] = ends.slice(-2);
    const isOnWay =
      a !== undefined &&
      b !== undefined &&
      (a.end === null || b.end === null || told.at === null
        ? a.end === b.end && b.end === told.at
        : isNear(b.end + ((b.end - a.end) / (b.at - a.at)) * (at - b.at), told.at));
    if (isOnWay) ends.pop();
    ends.push({ at, end: told.at });
  }
  return ends;
}

/** The step the end hangs on now: from the last one back to the one that waits for no other. */
function frontOf({ last, steps }: Forecast): (Expected & { id: string }) | null {
  let id = last;
  let front: (Expected & { id: string }) | null = null;
  while (id !== null) {
    const step: Expected | undefined = steps[id];
    if (!step) break;
    front = { id, ...step };
    id = step.behind;
  }
  return front;
}

/** One cause of a move. `last` is the moment with the end before it, `before` the one right before. */
function causeOf(
  told: Told,
  last: Moment,
  before: Moment,
  now: Moment,
  by: number,
): Pick<Move, "cause" | "step"> {
  const isIn = (at: number | null | undefined) => at != null && at > last.at && at <= now.at;
  const undone = told.changes.find(({ op, at }) => (op === "reopen" || op === "undo") && isIn(at));
  if (undone) return { cause: "undone", step: undone.step };
  const changed = now.known.steps.filter(({ reason }) => isIn(reason?.at));
  const first = changed.find(({ state }) => state !== "dropped") ?? changed[0];
  if (first) return { cause: "plan", step: first.id };
  if (before.told.none?.why === "stopped") return { cause: "stopped", step: before.told.none.step };

  const was = frontOf(last.told);
  const front = frontOf(now.told);
  const ended = now.known.steps.find(({ state, ended: at }) => state === "done" && isIn(at));
  // The answer came: what was expected of it goes, and the time it took stays.
  if (was?.why === "waiting" && now.told.steps[was.id]?.why !== "waiting")
    return { cause: "waited", step: was.id };
  if (by < 0) return { cause: "faster", step: ended?.id ?? was?.id ?? null };
  if (front?.why === "waiting") return { cause: "waited", step: front.id };
  if (front?.why === "todo") return { cause: "late", step: front.id };
  // A step that is done tells how long the others take.
  if (front?.why === "doing" && ended) return { cause: "over", step: ended.id };
  return { cause: "over", step: front?.id ?? ended?.id ?? null };
}

/**
 * Moves of one cause and step that go on are one. Then a short one right after another belongs to it,
 * whatever its cause, and what is still short is not listed.
 */
function joined(moves: readonly Move[]): Move[] {
  const join = (list: readonly Move[], belongs: (last: Move, next: Move) => boolean): Move[] =>
    list.reduce<Move[]>((all, move) => {
      const last = all.at(-1);
      if (last && move.from - last.to < NEAR_MS && belongs(last, move))
        all[all.length - 1] = { ...last, to: move.to, by: last.by + move.by, end: move.end };
      else all.push(move);
      return all;
    }, []);
  const isSame = (last: Move, next: Move) => last.cause === next.cause && last.step === next.step;
  return join(
    join(moves, isSame),
    (last, next) => isSame(last, next) || Math.abs(next.by) < LEAST_MS,
  ).filter(({ by }) => Math.abs(by) >= LEAST_MS);
}
