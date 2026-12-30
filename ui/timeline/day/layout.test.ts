import { describe, expect, it } from "vitest";
import type { AppRequest, Call, Project } from "../../../shared/app.ts";
import { layoutOf, type Room } from "./layout.ts";
import type { Day, DayRow } from "./today.ts";

const MINUTE = 60_000;
const at = (hour: number, minute = 0) => new Date(2026, 4, 12, hour, minute).getTime();
const NOW = at(14, 30);

const row = (from: number, to: number, waits: number | null = null): DayRow => ({
  call: { id: "codex/a" } as Call,
  clips: [{ name: "Work", from, to }],
  waits,
});
const day = (projects: { rows: DayRow[]; asked?: boolean }[]): Day => ({
  ...{ from: at(9), to: NOW + 60 * MINUTE, now: NOW },
  projects: projects.map(({ rows, asked = false }, i) => ({
    project: { id: `p${i}` } as Project,
    plan: null,
    rows,
    requests: asked ? [{} as AppRequest] : [],
  })),
});
const ROOM: Room = { width: 1440, height: 804, isNarrow: false, here: "p0" };
const FIVE = Array.from({ length: 5 }, () => row(at(10), at(11)));

describe("the place of the day", () => {
  it("shares the height among the rows, between the least and the most", () => {
    const three = day([{ rows: FIVE }, { rows: FIVE }, { rows: FIVE.slice(0, 2) }]);
    expect(layoutOf(three, ROOM).row).toBe(40);
    expect(layoutOf(three, { ...ROOM, height: 400 }).row).toBe(30);
    expect(layoutOf(day([{ rows: FIVE }]), ROOM).row).toBe(42);
    expect(layoutOf(day([]), ROOM).bands).toEqual([]);
  });

  it("puts the projects below each other without touching, whatever they hold", () => {
    for (const width of [360, 700, 740, 1000, 1440])
      for (const asked of [true, false]) {
        const isNarrow = width < 720;
        const one = { rows: [row(at(10), at(11))], asked };
        const { bands } = layoutOf(day([one, one, one]), { ...ROOM, width, isNarrow });
        for (const [i, band] of bands.entries()) {
          const next = bands[i + 1];
          if (next) expect(band.top + band.height).toBeLessThan(next.top);
          expect(band.left + band.width).toBeLessThan(width);
        }
      }
  });

  it("says what waits right of now while there is room, then below the name, then at its end", () => {
    const known = day([{ rows: FIVE }]);
    const waits = (width: number, isNarrow = false) =>
      layoutOf(known, { ...ROOM, width, isNarrow }).waits;
    expect(waits(1440)).toBe("right");
    expect(waits(1000)).toBe("below");
    expect(waits(700, true)).toBe("end");
  });
});

describe("a clip", () => {
  const first = (one: DayRow) => {
    const { bands, now, scale } = layoutOf(day([{ rows: [one] }]), ROOM);
    const { clips, wait } = bands[0]!.rows[0]!;
    return { clip: clips[0]!, wait, now, scale };
  };

  it("is as long as the work, with 2 px between it and what follows, and never gone", () => {
    const { clip, scale } = first(row(at(10), at(11)));
    expect(clip.left).toBeCloseTo(scale.at(at(10)));
    expect(clip.width).toBeCloseTo(60 * scale.perMinute - 2);
    expect(first(row(at(10), at(10))).clip.width).toBe(3);
  });

  it("ends before the yellow, which reaches the line of now however short it is", () => {
    for (const minutes of [0, 1, 30]) {
      const since = NOW - minutes * MINUTE;
      const { clip, wait, now } = first(row(at(10), since, since));
      expect(wait!.width).toBeGreaterThanOrEqual(6);
      expect(wait!.left + wait!.width).toBeLessThanOrEqual(now);
      expect(wait!.left + wait!.width).toBeGreaterThanOrEqual(now - 2);
      expect(clip.left + clip.width).toBeCloseTo(wait!.left - 2);
    }
  });
});

describe("the hours", () => {
  const named = (known: Day, width = 1440) =>
    layoutOf(known, { ...ROOM, width, isNarrow: width < 720 })
      .hours.filter(({ isNamed }) => isNamed)
      .map((hour) => new Date(hour.at).getHours());

  it("are named where the label has room and is not at now", () => {
    expect(named(day([]))).toEqual([9, 10, 11, 12, 13, 14, 15]);
    expect(named({ ...day([]), now: at(14, 5) })).toEqual([9, 10, 11, 12, 13, 15]);
    expect(named(day([]), 480)).toEqual([9, 11, 13]);
  });
});
