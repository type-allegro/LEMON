import { describe, expect, it } from "vitest";
import { MINUTE, NOON } from "./madeEvents.ts";
import {
  LONGEST_MS,
  NARROW_PER_PX,
  SHORTEST_MS,
  firstScale,
  following,
  kept,
  liveScale,
  moveBy,
  resized,
  resumed,
  showing,
  timeAt,
  toLive,
  wholeScale,
  xOf,
  zoomBy,
  zoomPart,
  zoomTo,
} from "./scale.ts";

const W = 1204;
const start = liveScale(W, NOON);
const FIRST = NOON - 300 * MINUTE;

describe("the scale (section 12.5)", () => {
  it("starts as the drafts: 26 px a minute, now 112 px from the right edge", () => {
    expect(xOf(start, NOON) - xOf(start, NOON - MINUTE)).toBeCloseTo(26);
    expect(W - xOf(start, NOON)).toBeCloseTo(112, 0);
  });

  it("holds 5, 10 or 20 minutes at first, the shortest with room for all that happened", () => {
    const held = (minutes: number, width = W, usual?: number) => {
      const scale = firstScale(width, NOON - minutes * MINUTE, NOON, usual);
      const first = xOf(scale, NOON - minutes * MINUTE);
      const all = (width * scale.perPx) / MINUTE;
      if (all <= 20.01) expect(first).toBeGreaterThanOrEqual(6);
      expect(xOf(scale, NOON)).toBeCloseTo(liveScale(width, NOON).live!);
      return Math.round(all);
    };
    expect([0, 1, 4.4, 4.6, 9, 9.2, 18, 18.3].map((minutes) => held(minutes))).toEqual([
      5, 5, 5, 10, 10, 20, 20, 46,
    ]);
    expect(held(600)).toBe(46);
    // The narrow window holds 13 minutes: no more than that, also with something older.
    expect([1, 7, 9.5].map((minutes) => held(minutes, 294, NARROW_PER_PX))).toEqual([5, 10, 13]);
  });

  it("starts as the drafts without an event, or while the first one is not known", () => {
    expect(firstScale(W, null, NOON)).toEqual(start);
    expect(firstScale(294, null, NOON, NARROW_PER_PX)).toEqual(liveScale(294, NOON, NARROW_PER_PX));
  });

  it("starts in the narrow window as its draft: 22 px a minute, and the time of now has room", () => {
    const narrow = liveScale(294, NOON, NARROW_PER_PX);
    expect(xOf(narrow, NOON) - xOf(narrow, NOON - MINUTE)).toBeCloseTo(22);
    expect(294 - xOf(narrow, NOON)).toBeCloseTo(36.6);
  });

  it("goes on from where it stood when an earlier time is left, else as `Live`", () => {
    const stood = { ...moveBy(start, -400, FIRST, NOON), live: null };
    const later = NOON + MINUTE;
    expect(resumed(stood, later).from).toBe(stood.from);
    expect(resumed(stood, later).live).toBeCloseTo(xOf(stood, later));
    // Now has crept out of the picture, or to its edge, where it would have no room.
    for (const minutes of [2, 300]) {
      const long = NOON + minutes * MINUTE;
      const next = resumed({ ...start, live: null }, long);
      expect(next).toEqual(toLive(start, long));
    }
    expect(resumed({ ...start, live: null }, NOON).live).toBeCloseTo(start.live!);
  });

  it("follows a moment that runs: it stands where now stands, and the picture moves", () => {
    const at = timeAt(start, 500);
    expect(following(start, at)).toBe(start);
    const next = following(start, timeAt(start, start.live! + 30));
    expect(xOf(next, timeAt(start, start.live! + 30))).toBeCloseTo(start.live!);
    expect(next.from - start.from).toBeCloseTo(30 * start.perPx, 3);
  });

  it("keeps now at its place while time passes, until now is off the screen", () => {
    const later = NOON + 7 * MINUTE;
    expect(xOf(kept(start, later), later)).toBeCloseTo(start.live!);
    const past = moveBy(start, 500, FIRST, NOON);
    expect(past.live).toBeNull();
    expect(kept(past, later)).toBe(past);
    expect(toLive(past, later).live).toBeCloseTo(start.live!);
    expect(toLive(past, later).perPx).toBe(past.perPx);
  });

  it("zooms at the pointer", () => {
    for (const x of [0, 333, W])
      for (const factor of [0.5, 3]) {
        const next = zoomBy(start, x, factor, NOON);
        expect(next.perPx).toBeCloseTo(start.perPx * factor);
        expect(timeAt(next, x)).toBeCloseTo(timeAt(start, x), 3);
      }
  });

  it("shows from 10 seconds to 30 days, and holds the pointer's moment at the ends too", () => {
    const near = zoomBy(start, 200, 1e-9, NOON);
    const far = zoomBy(start, 200, 1e9, NOON);
    expect(near.perPx * W).toBeCloseTo(SHORTEST_MS);
    expect(far.perPx * W).toBeCloseTo(LONGEST_MS);
    expect(timeAt(near, 200)).toBeCloseTo(timeAt(start, 200), 3);
    expect([zoomPart(far), zoomPart(near)]).toEqual([0, 1]);
  });

  it("follows the slider and tells it its place", () => {
    for (const part of [0, 0.3, 0.55, 1])
      expect(zoomPart(zoomTo(start, part, 600, NOON))).toBeCloseTo(part);
    expect(zoomPart(start)).toBeCloseTo(0.55, 2);
  });

  it("moves with the hand and never loses the work from sight", () => {
    expect(timeAt(moveBy(start, 100, FIRST, NOON), 100)).toBeCloseTo(start.from, 3);
    const left = moveBy(start, -1e9, FIRST, NOON);
    const right = moveBy(start, 1e9, FIRST, NOON);
    expect(xOf(left, NOON)).toBeCloseTo(40);
    expect(xOf(right, FIRST)).toBeCloseTo(W - 40);
  });

  it("shows everything, and of more than 30 days the last ones", () => {
    const all = wholeScale(W, FIRST, NOON);
    expect(xOf(all, FIRST)).toBeCloseTo(6);
    expect(all.live).toBeCloseTo(start.live!);
    expect(wholeScale(W, NOON - 3 * LONGEST_MS, NOON).perPx * W).toBeCloseTo(LONGEST_MS);
    expect(wholeScale(W, NOON, NOON).perPx * W).toBeCloseTo(SHORTEST_MS);
  });

  it("keeps the right edge when the panel changes its width", () => {
    const next = resized(start, 700, NOON);
    expect(next.width - next.live!).toBeCloseTo(W - start.live!);
    expect(next.perPx).toBe(start.perPx);
  });

  it("moves just so far that the playhead is seen", () => {
    expect(showing(start, NOON - MINUTE, NOON)).toEqual(start);
    const past = showing(start, FIRST, NOON);
    expect(xOf(past, FIRST)).toBeCloseTo(40);
    expect(xOf(showing(past, NOON, NOON), NOON)).toBeCloseTo(W - 40);
  });
});
