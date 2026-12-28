import { describe, expect, it } from "vitest";
import { MINUTE, NOON, made, madePlan, madeStep } from "./calc/madeEvents.ts";
import { build, drawn, kept, liveScale, rowsOf, zoomBy } from "./calc/index.ts";
import { lanesOf, near, originOf, type LanePicture } from "./picture.ts";

const min = (minutes: number) => NOON + minutes * MINUTE;
const words = { read: 25, plan: 25, edit: 25, check: 37, run: 19, bench: 56, merge: 31, wait: 25 };
const A = { step: "a" };
const B = { ...A, call: "codex/b", actor: "codex" } as const;
const model = build(
  [
    made(1, "run", min(-60), { ...A, until: min(-30) }),
    made(2, "edit", min(-20), { ...A, until: min(-19) }),
    made(3, "run", min(-10), { ...A, until: null }),
    made(4, "read", min(-25), { ...B, until: min(-24) }),
    made(5, "check", min(-8), { ...B, until: min(-6), ok: false }),
    made(6, "wait", min(-1), { ...A, call: null, actor: "other", until: null }),
  ],
  madePlan([madeStep("a")]),
  [],
);
const start = liveScale(1204, NOON);
const [row] = rowsOf(model, { now: NOON });
function lanesAt(now: number, scale = start): LanePicture[] {
  const view = kept(scale, now);
  const [track] = drawn([row!], view, { now, top: 0, bottom: 400, words });
  return lanesOf(row!, track!, view, now);
}

describe("the picture of a track", () => {
  it("has a lane for each agent and one over them, each with what is its own", () => {
    const lanes = lanesAt(NOON);
    expect(lanes.map(({ who }) => who)).toEqual(["claude-code", "codex", "other"]);
    expect(lanes.map(({ clips }) => clips.map(({ kind }) => kind))).toEqual([
      ["run", "edit", "run"],
      ["read", "check"],
      ["wait"],
    ]);
    expect(lanes[1]!.clips[1]).toMatchObject({ mark: "failed", low: true });
  });

  it("stays the same while the time passes: what goes on ends at now, by itself", () => {
    const before = lanesAt(NOON);
    const after = lanesAt(NOON + 20_000);
    expect(near(before, after)).toBe(true);
    const [first, , whole] = before;
    // The one that began before the picture has its left edge there, the last one its right at now.
    expect(first!.clips[0]).toMatchObject({ left: null });
    expect(whole!.clips).toMatchObject([{ right: null }]);
    expect(first!.clips[1]!.left).not.toBeNull();
    expect(first!.clips[1]!.right).not.toBeNull();
  });

  it("is another one when a clip ended, or when the scale changed", () => {
    const before = lanesAt(NOON);
    expect(near(before, lanesAt(NOON, zoomBy(start, 0, 2, NOON)))).toBe(false);
    const [lane] = before;
    const ended = lane!.clips.map((clip, i) => (i === 2 ? { ...clip, right: 40 } : clip));
    expect(near(lane, { ...lane, clips: ended })).toBe(false);
  });

  it("puts a tick where its event was, and none on what waits", () => {
    const [own, other, whole] = lanesAt(NOON);
    expect(own!.ticks.map(({ event }) => event)).toEqual([2, 3]);
    expect(other!.ticks.map(({ event, strong }) => [event, strong])).toEqual([
      [4, false],
      [5, false],
    ]);
    expect(whole!.ticks).toEqual([]);
    expect(own!.ticks[0]!.strong).toBe(true);
  });
});

describe("the origin of the picture", () => {
  it("stands still while the picture moves, and is never far", () => {
    const later = { ...start, from: start.from + 500 * start.perPx };
    expect(originOf(later)).toBe(originOf(start));
    for (const perPx of [8, 2300, 2_000_000]) {
      const scale = { ...start, perPx };
      const away = (scale.from - originOf(scale)) / perPx;
      expect(away).toBeGreaterThanOrEqual(0);
      expect(away).toBeLessThan(100_000);
    }
  });
});

describe("two pictures that are the same", () => {
  it("may differ by what nobody sees", () => {
    expect(near({ x: 10, list: [1, "a", null] }, { x: 10.02, list: [1.01, "a", null] })).toBe(true);
    expect(near({ x: 10 }, { x: 10.1 })).toBe(false);
    expect(near([1], [1, 2])).toBe(false);
    expect(near({ x: null }, { x: 0 })).toBe(false);
    expect(near({ x: 1 }, { y: 1 })).toBe(false);
  });
});
