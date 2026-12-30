import { expect, it } from "vitest";
import type { Move } from "../../scene/drift.ts";
import { min, MINUTE } from "../../scene/testing.ts";
import { bandsOf, endAt, endsIn, isAsPlanned, minutesOf, stepOf, sumsOf, wayOf } from "./way.ts";

const move = (cause: Move["cause"], at: number, by: number, end: number): Move => ({
  ...{ cause, step: "s", from: min(at - 1), to: min(at), by: by * MINUTE, end: min(end) },
});
const told = (way: ReturnType<typeof wayOf>) =>
  way!.lines.map((line) => line.map(({ at, end }) => [at, end].map((t) => (t - min(0)) / MINUTE)));
const ends = (...all: [number, number | null][]) =>
  all.map(([at, end]) => ({ at: min(at), end: end === null ? null : min(end) }));

it("goes straight up or down at each move, with a circle at each turn", () => {
  const moves = [move("late", 5, 10, 40), move("faster", 8, -4, 36)];
  const way = wayOf({ first: min(30), ends: ends([0, 30], [5, 40], [8, 36]), moves }, min(12))!;
  expect(told(way)).toEqual([
    [
      [0, 30],
      [5, 30],
      [5, 40],
      [8, 40],
      [8, 36],
      [12, 36],
    ],
  ]);
  expect(way.turns.map(({ move }) => move?.cause ?? null)).toEqual([null, "late", "faster"]);
  expect([4, 5, 9].map((at) => (endAt(way, min(at)) - min(0)) / MINUTE)).toEqual([30, 40, 36]);
});

it("keeps a span below the line, also where the line moves in it", () => {
  const moves = [move("late", 5, 10, 40)];
  const way = wayOf({ first: min(30), ends: ends([0, 30], [5, 40]), moves }, min(12))!;
  const edge = (from: number, to: number) =>
    endsIn(way, min(from), min(to)).map(({ at, end }) =>
      [at, end].map((t) => (t - min(0)) / MINUTE),
    );
  expect(edge(3, 8)).toEqual([
    [3, 30],
    [5, 30],
    [5, 40],
    [8, 40],
  ]);
  expect(edge(6, 8)).toEqual([
    [6, 40],
    [8, 40],
  ]);
});

it("breaks off where the plan had no end, and goes on where it had one again", () => {
  const moves = [move("stopped", 9, 6, 36)];
  const all = ends([0, 30], [5, 30], [6, null], [8, null], [9, 36]);
  expect(told(wayOf({ first: min(30), ends: all, moves }, min(12)))).toEqual([
    [
      [0, 30],
      [6, 30],
    ],
    [
      [9, 30],
      [9, 36],
      [12, 36],
    ],
  ]);
  const lost = wayOf({ first: min(30), ends: ends([0, 30], [6, null]), moves: [] }, min(12));
  expect(told(lost)).toEqual([
    [
      [0, 30],
      [6, 30],
    ],
  ]);
});

it("has no line when nobody could ever say the end", () => {
  expect(wayOf({ first: null, ends: ends([0, null]), moves: [] }, min(5))).toBeNull();
  expect(wayOf({ first: null, ends: [], moves: [] }, min(5))).toBeNull();
});

it("tells the times in which the person was asked, each once, with its requests", () => {
  const wait = (step: string | null, from: number, to: number) => ({
    ...{ id: String(from), call: null, step, from: min(from), to: to === Infinity ? to : min(to) },
  });
  const waits = [wait("b", 3, 6), wait("a", 2, 4), wait(null, 0, 9), wait("a", 8, Infinity)];
  expect(bandsOf(waits, min(0), min(10))).toEqual([
    { from: min(2), to: min(6), requests: 2 },
    { from: min(8), to: min(10), requests: 1 },
  ]);
  // Nothing of what came after the moment that is looked at.
  expect(bandsOf(waits, min(0), min(2.5))).toEqual([{ from: min(2), to: min(2.5), requests: 1 }]);
});

it("sums each cause that occurred, and what made the end earlier as such", () => {
  const moves = [
    move("late", 1, 16, 0),
    move("late", 2, 1.4, 0),
    move("plan", 3, 3, 0),
    move("plan", 4, -2, 0),
    move("faster", 5, -3, 0),
  ];
  const sums = sumsOf({ moves, waited: 3 * MINUTE });
  expect(sums.later.map(({ cause, by }) => [cause, minutesOf(by)])).toEqual([
    ["late", 17],
    ["plan", 3],
  ]);
  expect([minutesOf(sums.waited), sums.pushed, minutesOf(sums.earlier)]).toEqual([3, 0, 5]);
  const pushed = sumsOf({ moves: [move("waited", 1, 2, 0)], waited: 3 * MINUTE });
  expect(minutesOf(pushed.pushed)).toBe(2);
  expect(sumsOf({ moves: [], waited: 0 })).toEqual({ waited: 0, pushed: 0, later: [], earlier: 0 });
});

it("says the end is as planned when it moved by less than half a minute", () => {
  expect(isAsPlanned({ first: min(30), last: min(30.4) })).toBe(true);
  expect(isAsPlanned({ first: min(30), last: min(31) })).toBe(false);
  expect(isAsPlanned({ first: min(30), last: null })).toBe(false);
});

it("keeps the lines across apart, also for a plan of many hours", () => {
  expect(stepOf(19.5)).toBe(5);
  expect(stepOf(0.5)).toBe(120);
});
