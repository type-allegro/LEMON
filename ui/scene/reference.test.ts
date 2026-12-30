// The plan of the reference (docs/design/canvas-timeline/SPEC.md chapter 16), with its sizes, its
// expected minutes and its times, by the rules of docs/canvas-timeline.md section 4.
import { expect, it } from "vitest";
import { driftOf } from "./drift.ts";
import { scenePast } from "./past.ts";
import { sceneNow } from "./scene.ts";
import { at, MINUTE, story } from "./testing.ts";

const clock = (time: number | null | undefined) =>
  time == null ? null : new Date(time).toTimeString().slice(0, 5);
const now = (minutes: number) => sceneNow(story(minutes), at(minutes));

it("ends at 14:52 at 14:31, as the chapter says", () => {
  const { end, percent, requests, changed, steps } = now(41);
  expect(clock(end!.at)).toBe("14:52");
  expect(end!.last).toBe("s4");
  expect(percent).toMatchObject({ steps: 15, done: 6 });
  expect(
    requests.map(({ id, number, minutes, step, blocks }) => [id, number, minutes, step, blocks]),
  ).toEqual([
    ["dep", 1, 2, "b3", ["b4", "b5", "d2"]],
    ["date", 2, 1, "c3", ["c4"]],
  ]);
  // Neither answer moves the end: it hangs on the reports.
  expect(Object.values(end!.answered).map(clock)).toEqual(["14:52", "14:52"]);
  expect(changed!.added.map(({ id }) => id)).toEqual(["b3"]);
  expect(steps.filter(({ look }) => look === "waiting").map(({ id }) => id)).toEqual(["b3", "c3"]);
});

it("ends at 14:56 at 14:38, as the chapter says, and at 14:53 before the change", () => {
  const { end, percent, requests, changed } = now(48);
  expect(clock(end!.at)).toBe("14:56");
  expect(percent).toMatchObject({ steps: 16, done: 11 });
  expect(requests).toEqual([]);
  expect(changed!.added.map(({ id }) => id)).toEqual(["s5", "s6"]);
  expect(changed!.dropped.map(({ id }) => id)).toEqual(["s4"]);
  expect([clock(changed!.end.before), clock(changed!.end.after)]).toEqual(["14:53", "14:56"]);
});

it("ends at 14:51 at 14:18, and at 14:39 at 13:51, where the chapter has 14:35", () => {
  expect(clock(now(28).end!.at)).toBe("14:51");
  // The chapter gives the two first steps of a feature to two conversations before they began. By rule
  // 4 one conversation works on a feature nobody began, one step after the other.
  expect(clock(now(1).end!.at)).toBe("14:39");
  expect(clock(now(2).end!.at)).toBe("14:35");
});

it("tells the same of a moment from the end of the story as it did then", () => {
  const told = story(66);
  for (const minutes of [1, 28, 41, 48]) {
    const then = scenePast(told, at(minutes));
    expect([minutes, then.end!.at]).toEqual([minutes, now(minutes).end!.at]);
    expect(
      then.steps.map(({ id, look }) => [id, look]).filter(([, look]) => look !== "dropped"),
    ).toEqual(
      now(minutes).steps.flatMap(({ id, look }) => (look === "dropped" ? [] : [[id, look]])),
    );
  }
});

it("lists the four moves of the chapter, and the start of the first two steps", () => {
  const { moves, waited, last } = driftOf(story(66), at(66));
  expect(
    moves.map(({ from, to, cause, step, by, end }) => [
      ...[clock(from), clock(to), cause, step, Math.round((by / MINUTE) * 100) / 100, clock(end)],
    ]),
  ).toEqual([
    ["13:50", "13:51", "late", "c1", 1.75, "14:39"],
    ["13:51", "13:52", "faster", "c1", -4.75, "14:35"],
    ["13:52", "14:08", "late", "s1", 16, "14:51"],
    ["14:26", "14:27", "late", "s3", 1, "14:52"],
    ["14:35", "14:36", "over", "s3", 1, "14:53"],
    ["14:37", "14:38", "plan", "s5", 3, "14:56"],
    ["14:55", "14:55", "faster", "s6", -0.6, "14:55"],
  ]);
  expect(waited).toBe(3 * MINUTE);
  expect(clock(last)).toBe("14:55");
});
