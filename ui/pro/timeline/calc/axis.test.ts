import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { axisOf, dayText, hasSeconds, momentText, textWidth } from "./axis.ts";
import { LONGEST_MS, SHORTEST_MS, liveScale, type Scale } from "./scale.ts";

const zone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = "Asia/Seoul";
});
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const W = 1204;
const scale = (from: number, span: number, width = W): Scale => ({
  width,
  perPx: span / width,
  from,
  live: null,
});
const labels = (axis: ReturnType<typeof axisOf>) => axis.marks.flatMap((mark) => mark.label ?? []);
const time = (hour: number, minute = 0, second = 0, day = 18) =>
  new Date(2026, 2, day, hour, minute, second).getTime();

describe("the axis (section 12.5)", () => {
  it("has the marks of the drafts: a label each 5 minutes and a line each minute", () => {
    const now = time(14, 31);
    const axis = axisOf(liveScale(W, now), { now, language: "en" });
    expect(labels(axis)).toEqual([
      ...["13:50", "13:55", "14:00", "14:05", "14:10", "14:15", "14:20", "14:25"],
    ]);
    expect(axis.marks.filter((mark) => mark.big).map((mark) => mark.at)).toContain(time(14, 30));
    expect(axis.marks[1]!.x - axis.marks[0]!.x).toBeCloseTo(26);
    expect(axis.head.label).toBe("14:31");
    expect(axis.ahead).toBeCloseTo(axis.head.x);
  });

  it("has the time of the playhead whole at both edges", () => {
    const from = time(14);
    const at = (minute: number) =>
      axisOf(scale(from, 60 * 60_000, 300), { now: time(15), at: time(14, minute), language: "en" })
        .head;
    const half = textWidth("14:00") / 2 + 5;
    expect(at(30)).toMatchObject({ x: 150, middle: 150 });
    expect(at(0)).toMatchObject({ x: 0, middle: half });
    expect(at(59)).toMatchObject({ x: 295, middle: 300 - half });
  });
  it("has labels that can be read at every scale, clear of each other and of the playhead", () => {
    const now = time(14, 31, 7);
    for (const language of ["en", "ko"] as const)
      for (const width of [294, W, 2300])
        for (let span = SHORTEST_MS; span <= LONGEST_MS; span *= 1.13) {
          const view = scale(now - span * 0.907, span, width);
          const axis = axisOf(view, { now, at: now - span * 0.4, language });
          const boxes = axis.marks.flatMap(({ x, label }) =>
            label === null ? [] : [{ left: x + 5, right: x + 5 + textWidth(label) }],
          );
          const half = textWidth(axis.head.label) / 2 + 5;
          if (width > 300) expect(boxes.length).toBeGreaterThan(1);
          expect(axis.marks.length).toBeLessThan(width / 5);
          boxes.forEach((box, i) => {
            expect(box.right).toBeLessThanOrEqual(width);
            if (i > 0) expect(box.left).toBeGreaterThan(boxes[i - 1]!.right + 2);
            const { middle } = axis.head;
            expect(box.right < middle - half || box.left > middle + half).toBe(true);
          });
        }
  });

  it("names midnight, and the day at the left edge when it is not today", () => {
    const now = time(3);
    const view = scale(time(20, 0, 0, 17), 8 * 3_600_000);
    const en = axisOf(view, { now, language: "en" });
    expect(labels(en)).toContain("Mar 18");
    expect(en.marks.find((mark) => mark.day)!.at).toBe(time(0));
    expect(en.day).toBe("Mar 17");
    const ko = axisOf(view, { now, language: "ko" });
    expect(labels(ko)).toContain("3월 18일");
    expect(ko.day).toBe("3월 17일");
    expect(axisOf(liveScale(W, time(14)), { now: time(14), language: "en" }).day).toBeNull();
  });

  it("shows seconds where a minute is wide", () => {
    const now = time(14, 31, 7);
    const axis = axisOf(scale(now - 9_000, 10_000), { now, language: "en" });
    expect(labels(axis)).toContain("14:31:00");
    expect(axis.head.label).toBe("14:31:07");
    expect([hasSeconds(scale(now, 10_000)), hasSeconds(liveScale(W, now))]).toEqual([true, false]);
  });

  it("follows the clock of the person through a day of 23 hours", () => {
    process.env.TZ = "America/New_York";
    const from = time(0, 0, 0, 7);
    const axis = axisOf(scale(from, 3 * 86_400_000), { now: from, language: "en" });
    const hours = axis.marks.filter((mark) => mark.big).map((mark) => new Date(mark.at).getHours());
    expect(new Set(hours)).toEqual(new Set([0, 6, 12, 18]));
    expect(axis.marks.filter((mark) => mark.day)).toHaveLength(3 + 1);
    // There is no 2:00 in this night, and 3:00 comes once.
    const night = axisOf(scale(time(18, 0, 0, 7), 36 * 3_600_000), { now: from, language: "en" });
    const marks = night.marks.map((mark) => new Date(mark.at).getHours());
    expect(marks.slice(6, 10)).toEqual([0, 1, 3, 4]);
  });

  it("writes a moment of another day with the day, of another year with the year", () => {
    expect(momentText(time(9, 5), "en", time(12))).toBe("09:05");
    expect(momentText(time(9, 5, 3), "ko", time(12, 0, 0, 20), true)).toBe("3월 18일 09:05:03");
    expect(dayText(time(0), "en", new Date(2027, 0, 1).getTime())).toBe("Mar 18, 2026");
  });
});
