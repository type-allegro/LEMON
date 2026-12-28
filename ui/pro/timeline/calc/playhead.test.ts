import { describe, expect, it } from "vitest";
import { MINUTE, NOON, made } from "./madeEvents.ts";
import { build } from "./model.ts";
import { moved, playback, playedAt, stepped } from "./playhead.ts";

const min = (minutes: number) => NOON + minutes * MINUTE;
const events = [0, 1, 1, 2, 62].map((minute, i) => made(i + 1, "read", min(minute)));
const model = build(events, null, []);

describe("the playhead", () => {
  it("goes from event to event, past the last one to now", () => {
    expect(stepped(model, null, "previous")).toBe(min(62));
    expect(stepped(model, min(2), "previous")).toBe(min(1));
    expect(stepped(model, min(1), "previous")).toBe(min(0));
    expect(stepped(model, min(0), "previous")).toBe(min(0));
    expect(stepped(model, min(1), "next")).toBe(min(2));
    expect(stepped(model, min(30), "next")).toBe(min(62));
    expect(stepped(model, min(62), "next")).toBeNull();
    expect(stepped(model, null, "next")).toBeNull();
    expect([stepped(model, min(2), "first"), stepped(model, min(2), "now")]).toEqual([
      min(0),
      null,
    ]);
    expect(stepped(build([], null, []), null, "previous")).toBeNull();
  });

  it("goes by a minute, not before the first event and not past now", () => {
    const by = (at: number | null, minutes: number) => moved(model, at, minutes * MINUTE, min(63));
    expect(by(null, -1)).toBe(min(62));
    expect(by(min(30.5), 1)).toBe(min(31.5));
    expect([by(min(62.5), 1), by(null, 1)]).toEqual([null, null]);
    expect([by(min(0.5), -1), by(min(0), -1)]).toEqual([min(0), min(0)]);
    expect(moved(build([], null, []), null, -MINUTE, min(63))).toBeNull();
  });

  it("plays a minute in a second and shortens a quiet stretch", () => {
    const run = playback(model.events, min(0), min(63));
    expect(run.length).toBeCloseTo(2000 + 1500 + 1000);
    expect(playedAt(run, 0)).toBe(min(0));
    expect(playedAt(run, 500)).toBeCloseTo(min(0.5));
    expect(playedAt(run, 2000)).toBeCloseTo(min(2));
    expect(playedAt(run, 2750)).toBeCloseTo(min(32));
    expect(playedAt(run, 3500)).toBeCloseTo(min(62));
    expect(playedAt(run, run.length)).toBeNull();
    expect(playedAt(playback([], min(3), min(3)), 0)).toBeNull();
  });

  it("only goes forward", () => {
    const run = playback(model.events, min(0.5), min(63));
    let last = -Infinity;
    for (let elapsed = 0; elapsed < run.length; elapsed += 16) {
      const at = playedAt(run, elapsed)!;
      expect(at).toBeGreaterThanOrEqual(last);
      last = at;
    }
    expect(last).toBeGreaterThan(min(62.9));
  });
});
