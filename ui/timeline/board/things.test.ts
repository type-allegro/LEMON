import { describe, expect, it } from "vitest";
import type { AppEvent } from "../../../shared/app.ts";
import type { Clips } from "../../scene/clips.ts";
import { MINUTE } from "./seen.ts";
import { besideOf, binned, decisionOf } from "./things.ts";

const at = (minute: number) => minute * MINUTE;
const event = (id: number, until: number | null, more: Partial<AppEvent> = {}) =>
  ({ id, at: at(1), until: until === null ? null : at(until), ok: null, ...more }) as AppEvent;
const ids = (events: AppEvent[]) => events.map(({ id }) => id);

describe("the marks of a row", () => {
  it("are one for those that would lie on each other: the last of them", () => {
    const all = [event(1, 3.1), event(2, 3.4), event(3, 9), event(4, null)];
    expect(ids(binned(all, MINUTE))).toEqual([2, 3]);
    expect(ids(binned(all, MINUTE / 10))).toEqual([1, 2, 3]);
  });

  it("never hide a check that failed", () => {
    const all = [event(1, 3.1, { ok: false }), event(2, 3.4, { ok: true })];
    expect(ids(binned(all, MINUTE))).toEqual([1]);
    expect(ids(binned([...all, event(3, 3.6, { ok: false })], MINUTE))).toEqual([3]);
  });

  it("are in the order in which they ended", () => {
    expect(ids(binned([event(1, 9), event(2, 4)], 1))).toEqual([2, 1]);
  });
});

describe("the decision of a mark", () => {
  const told = { id: 7, at: at(5), actor: "codex" as const };
  const one = (more: object) =>
    ({ id: 3, event: null, created: at(5), actor: "codex", ...more }) as never;

  it("is that of the event, else that of the same moment and agent", () => {
    expect(decisionOf(told, [one({ id: 1 }), one({ id: 2, event: 7 })])).toBe("2");
    expect(decisionOf(told, [one({})])).toBe("3");
    expect(decisionOf(told, [one({ actor: "person" })])).toBeNull();
    expect(decisionOf(told, undefined)).toBeNull();
  });
});

describe("the keys of the line", () => {
  const clips = {
    ...{
      done: [
        { from: at(10), to: at(20) },
        { from: at(30), to: null },
      ],
      expected: [],
    },
    marks: { saved: [event(1, 15)], checked: [event(2, null)], decided: [event(3, 40)] },
  } as unknown as Clips;
  const from = (line: number, to: -1 | 1) =>
    besideOf(clips, { start: 0, now: at(60), end: null, line: at(line) }, to) / MINUTE;

  it("go to the next thing that happened, to the start and to now", () => {
    expect([from(10, 1), from(15, 1), from(20, 1), from(30, 1), from(40, 1)]).toEqual([
      ...[15, 20, 30, 40, 60],
    ]);
    expect([from(60, -1), from(15, -1), from(10, -1)]).toEqual([40, 10, 0]);
  });
});
