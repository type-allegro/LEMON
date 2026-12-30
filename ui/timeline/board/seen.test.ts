import { describe, expect, it } from "vitest";
import {
  centred,
  kept,
  MINUTE,
  momentAt,
  moved,
  seenOf,
  wheeled,
  whole,
  wholeEnd,
  zoomed,
  type Course,
} from "./seen.ts";

const START = Date.UTC(2026, 2, 18, 9);
const at = (minute: number) => START + minute * MINUTE;
const course = (now: number, end: number | null = null): Course => ({
  start: START,
  now: at(now),
  end: end === null ? null : at(end),
});
/** The two edges in minutes from the start. */
const minutes = ({ from, to }: { from: number; to: number }) =>
  [from, to].map((time) => Math.round(((time - START) / MINUTE) * 1000) / 1000);

describe("a board that follows now", () => {
  it("ends 54 % of its span behind now", () => {
    expect(minutes(seenOf(course(100, 200), 50, null))).toEqual([77, 127]);
  });

  it("ends 6 minutes behind the end of the plan at most", () => {
    expect(minutes(seenOf(course(100, 110), 50, null))).toEqual([66, 116]);
  });

  it("leaves a fifth of its span behind now also when nothing is to come", () => {
    expect(minutes(seenOf(course(100, 101), 50, null))).toEqual([60, 110]);
    expect(minutes(seenOf(course(100), 50, null))).toEqual([60, 110]);
    // A plan that is done has its end behind it.
    expect(minutes(seenOf(course(100, 70), 50, null))).toEqual([60, 110]);
  });

  it("never begins before the start", () => {
    expect(minutes(seenOf(course(4, 60), 50, null))).toEqual([0, 50]);
    expect(minutes(seenOf(course(100, 120), 360, null))).toEqual([0, 360]);
  });
});

describe("a board that was moved", () => {
  it("stays where it is while now goes on", () => {
    expect(minutes(seenOf(course(100, 200), 50, at(10)))).toEqual([10, 60]);
    expect(minutes(seenOf(course(130, 200), 50, at(10)))).toEqual([10, 60]);
  });

  it("goes to 2 minutes before the start and not further", () => {
    expect(moved(course(100), at(10), -5 * MINUTE)).toBe(at(5));
    expect(moved(course(100), at(10), -500 * MINUTE)).toBe(at(-2));
    expect(moved(course(100), at(10), 500 * MINUTE)).toBe(at(510));
  });
});

describe("the wheel with Ctrl", () => {
  const seen = seenOf(course(100, 200), 50, at(60));

  it("keeps the moment under the pointer in its place", () => {
    const { span, from } = wheeled(course(100, 200), seen, at(80), -100);
    expect(span).toBeCloseTo(50 * Math.exp(-0.4));
    // 40 % of the way across before and after.
    expect((at(80) - from!) / (span * MINUTE)).toBeCloseTo(0.4);
  });

  it("stays between 15 minutes and 6 hours", () => {
    expect(wheeled(course(100), seen, at(80), -5000).span).toBe(15);
    expect(wheeled(course(100), seen, at(80), 5000).span).toBe(360);
  });

  it("does not go further back than 2 minutes before the start", () => {
    expect(wheeled(course(100), seen, at(80), 5000).from).toBe(at(-2));
  });
});

describe("the bar of the zoom", () => {
  it("does not end the following", () => {
    expect(zoomed(course(100), 50, null, 62.5, at(100))).toEqual({ span: 62.5, from: null });
    expect(zoomed(course(100), 50, null, 1, at(100))).toEqual({ span: 15, from: null });
  });

  it("keeps the line in its place on a board that was moved", () => {
    const { span, from } = zoomed(course(100), 50, at(70), 25, at(100));
    expect([span, from]).toEqual([25, at(85)]);
  });

  it("keeps the middle while the line is outside", () => {
    expect(zoomed(course(100), 50, at(20), 30, at(100))).toEqual({ span: 30, from: at(30) });
  });
});

describe("the whole time", () => {
  it("goes from the start to 3 minutes behind the end", () => {
    expect(whole(course(41, 62))).toEqual({ span: 65, from: START });
    expect(whole(course(41))).toEqual({ span: 44, from: START });
    expect(whole(course(2))).toEqual({ span: 15, from: START });
  });

  it("shows the last 6 hours of what is longer, with now in it", () => {
    const { span, from } = whole(course(600, 640));
    expect([span, from]).toEqual([360, at(283)]);
  });

  it("brings the moment of a press into the middle, and not before the start", () => {
    expect(centred(course(100), at(60), 50)).toBe(at(35));
    expect(centred(course(100), at(10), 50)).toBe(START);
    expect(wholeEnd(course(100, 90))).toBe(at(103));
  });
});

describe("an earlier moment", () => {
  const seen = seenOf(course(200), 50, at(100));

  it("leaves the board alone while it is well inside", () => {
    expect(kept(course(200), seen, at(120))).toBe(at(100));
  });

  it("moves the board when it comes to an edge", () => {
    expect(kept(course(200), seen, at(100.5))).toBe(at(85.5));
    expect(kept(course(200), seen, at(149.5))).toBe(at(114.5));
    expect(kept(course(200), seen, at(1))).toBe(at(-2));
  });

  it("is between the start and now, and now itself when it is there", () => {
    expect(momentAt(START, at(50), at(20))).toBe(at(20));
    expect(momentAt(START, at(50), at(-20))).toBe(START);
    expect(momentAt(START, at(50), at(49.99))).toBeNull();
    expect(momentAt(START, at(50), at(70))).toBeNull();
  });
});
