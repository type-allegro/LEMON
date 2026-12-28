import { describe, expect, it } from "vitest";
import { dayStart } from "./axis.ts";
import { choicesOf, eventNear, listOf, rowAt, rowOf, type EventFilter } from "./list.ts";
import { MINUTE, NOON, made, madeProject } from "./madeEvents.ts";
import { build } from "./model.ts";

const ALL: EventFilter = { who: null, kinds: null };
const DAY = 1440 * MINUTE;
const events = [
  made(1, "read", NOON),
  made(2, "edit", NOON + MINUTE),
  made(3, "edit", NOON + DAY, { call: "codex/b", actor: "codex" }),
  made(4, "commit", NOON + DAY + MINUTE, { call: null, actor: "git", prompt: null }),
];
const model = build(events, null, []);
const said = (filter: EventFilter) => {
  const list = listOf(model, filter);
  return Array.from({ length: list.length }, (_, i) => {
    const row = rowAt(list, i)!;
    return row.type === "day" ? `day ${row.day.count}` : `${row.event.id} ${row.who}`;
  });
};

describe("the list of events (section 14.6)", () => {
  it("has the newest first, in groups by day", () => {
    expect(said(ALL)).toEqual([
      ...["day 2", "4 person", "3 codex", "day 2", "2 claude-code", "1 claude-code"],
    ]);
    const list = listOf(model, ALL);
    expect(list.days.map((day) => day.start)).toEqual([dayStart(NOON + DAY), dayStart(NOON)]);
    expect([rowAt(list, -1), rowAt(list, 6)]).toEqual([null, null]);
  });

  it("finds the row of one of several events of the same moment", () => {
    const twins = [1, 2, 3, 4].map((id) => made(id, "read", id < 4 ? NOON : NOON + MINUTE));
    const list = listOf(build(twins, null, []), ALL);
    const rows = (id?: number) => rowOf(list, NOON, id);
    // The head, then 4, 3, 2 and 1.
    expect([rows(), rows(1), rows(2), rows(3)]).toEqual([2, 4, 3, 2]);
    // One of another moment, or one the filter left out, is not at the line.
    expect([rows(4), rows(9)]).toEqual([2, 2]);
  });

  it("goes to the next event over the heads of the days", () => {
    const list = listOf(model, ALL);
    const from = (index: number, step: 1 | -1) => eventNear(list, index, step)?.id;
    expect([from(0, 1), from(1, 1), from(3, 1), from(3, -1)]).toEqual([4, 4, 2, 3]);
    expect([from(list.length, -1), from(0, -1), from(list.length, 1)]).toEqual([
      ...[1, undefined, undefined],
    ]);
  });

  it("has no head for today when the list says which day that is", () => {
    const today = dayStart(NOON + DAY);
    const list = listOf(model, ALL, today);
    expect(Array.from({ length: list.length }, (_, i) => rowAt(list, i)!.key)).toEqual([
      ...["event:4", "event:3", `day:${dayStart(NOON)}`, "event:2", "event:1"],
    ]);
    expect([rowOf(list, null), rowOf(list, NOON + DAY), rowOf(list, NOON)]).toEqual([0, 1, 4]);
    // Without an event of today the first head is one of an earlier day, and stays.
    const old = listOf(build(events.slice(0, 2), null, []), ALL, today);
    expect([old.length, rowOf(old, null)]).toEqual([3, 1]);
  });

  it("filters by agent and by kind", () => {
    expect(said({ who: new Set(["codex"]), kinds: null })).toEqual(["day 1", "3 codex"]);
    expect(said({ who: null, kinds: new Set(["read"]) })).toEqual(["day 1", "1 claude-code"]);
    expect(said({ who: new Set(["codex"]), kinds: new Set(["read"]) })).toEqual([]);
    const { who, kinds } = choicesOf(model);
    expect([...who]).toEqual([
      ["claude-code", 2],
      ["codex", 1],
      ["person", 1],
    ]);
    expect(kinds.get("edit")).toBe(2);
  });

  it("finds the row at the playhead: the last event up to it", () => {
    const list = listOf(model, ALL);
    expect(rowOf(list, null)).toBe(1);
    expect(rowOf(list, NOON + DAY)).toBe(2);
    expect(rowOf(list, NOON + 5 * MINUTE)).toBe(4);
    expect(rowOf(list, NOON - 1)).toBe(-1);
  });

  it("agrees with itself for any project", () => {
    const { events: many } = madeProject(2, 900, 5, 10 * MINUTE);
    const list = listOf(build(many, null, []), { who: null, kinds: new Set(["read", "edit"]) });
    expect(list.days.length).toBeGreaterThan(5);
    let last = Infinity;
    for (let i = 0; i < list.length; i++) {
      const row = rowAt(list, i)!;
      if (row.type === "day") continue;
      expect(row.event.at).toBeLessThanOrEqual(last);
      last = row.event.at;
      expect(rowAt(list, rowOf(list, last))).toMatchObject({ event: { at: last } });
    }
  });
});
