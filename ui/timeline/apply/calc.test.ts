import { describe, expect, it } from "vitest";
import type { Tool } from "../../../shared/journal.ts";
import type { SceneClip } from "../../scene/clips.ts";
import { beatsOf, CLIP, rowsIn, scaleOf, stretchesOf, ticksOf, waveOf } from "./calc.ts";

const MINUTE = 60_000;
/** Midnight here: the labels stand on whole steps from it. */
const DAY = new Date(2026, 0, 5).getTime();
const at = (minutes: number) => DAY + minutes * MINUTE;

describe("the rows", () => {
  it("are as far apart as the height of the view lets them, 98 to 118 px", () => {
    // 900 px without the title bar and the status row, as in the reference.
    const usual = rowsIn(828, 4, false);
    expect([usual.at(0), usual.at(1), usual.main]).toEqual([78, 196, 596]);
    expect(rowsIn(2000, 4, false).at(1)).toBe(196);
    expect(rowsIn(500, 4, false).at(1)).toBe(176);
    expect(rowsIn(500, 4, true).at(1)).toBe(170);
    // A bar of two lines takes its room from the rows, and nothing of the picture is below it.
    const tall = rowsIn(828, 4, false, 170);
    expect(tall.at(1)).toBeLessThan(usual.at(1));
    expect(tall.height + 170).toBeLessThanOrEqual(828);
    expect(rowsIn(828, 4, false, 126)).toMatchObject({ height: usual.height });
  });

  it("leave room for a clip and the names of its files", () => {
    const { at: row } = rowsIn(300, 9, true);
    expect(row(1) - row(0)).toBeGreaterThan(CLIP + 24);
  });
});

describe("the scale of the time", () => {
  it("goes from the beginning of the plan to the result, and is never shorter than 20 minutes", () => {
    const long = scaleOf(214, 1440, at(830), at(896));
    expect(long.at(at(830))).toBe(214);
    expect(long.at(at(896))).toBeLessThan(1440 - 60);
    const short = scaleOf(214, 1440, at(100), at(102));
    expect(short.to - short.from).toBeGreaterThanOrEqual(20 * MINUTE);
    expect(short.at(at(102))).toBeGreaterThan(1300);
  });

  it("has its times on whole steps of the day, never closer than their width", () => {
    const scale = scaleOf(214, 1440, at(823), at(896));
    const ticks = ticksOf(scale);
    expect(ticks[0]).toBe(at(830));
    expect(ticks[1]! - ticks[0]!).toBe(10 * MINUTE);
    const days = ticksOf(scaleOf(214, 1440, at(0), at(60 * 24 * 9)));
    expect(days.length).toBeGreaterThan(2);
    expect(days.length).toBeLessThan(14);
  });
});

const clip = (call: string, from: number, to: number | null, edits: [number, number][] = []) =>
  ({
    ...{ kind: "work", call, from: at(from), to: to === null ? null : at(to) },
    parts: [{ edits: edits.map(([minute, lines]) => ({ at: at(minute), lines })) }],
  }) as unknown as SceneClip;
const agents = new Map<never, Tool>([
  ["c1", "claude-code"],
  ["c2", "codex"],
] as never);

describe("the work on a feature", () => {
  it("joins what went on without a pause, whoever did it", () => {
    const all = stretchesOf(
      [clip("c2", 10.5, 15), clip("c1", 0, 10, [[4, 8]]), clip("c1", 20, 25)],
      agents,
      at(0),
      at(30),
    );
    expect(all).toMatchObject([
      { from: at(0), to: at(15), agents: ["claude-code", "codex"], edits: [{ lines: 8 }] },
      { from: at(20), to: at(25), agents: ["claude-code"] },
    ]);
  });

  it("leaves out waiting and words, and ends with the result", () => {
    const wait = { ...clip("c1", 1, 2), kind: "wait" } as SceneClip;
    const all = stretchesOf(
      [
        wait,
        clip("c1", 5, 5),
        clip("c1", 8, 8, [[8, 3]]),
        clip("c1", 20, null),
        clip("c1", 40, 41),
      ],
      agents,
      at(0),
      at(30),
    );
    expect(all.map(({ from, to }) => [from, to])).toEqual([
      [at(8), at(8)],
      [at(20), at(30)],
    ]);
  });

  it("is drawn with the lines of its edits, and with dots where nothing was written", () => {
    const [one] = stretchesOf([clip("c1", 0, 10, [[5, 20]])], agents, at(0), at(10));
    const beats = beatsOf(one!, 41);
    expect(beats).toHaveLength(41);
    expect(Math.max(...beats)).toBe(beats[20]);
    expect(beats[0]).toBe(0);
    const heights = [...waveOf(beats, 20).matchAll(/v([\d.]+)/g)].map(([, height]) =>
      Number(height),
    );
    expect(heights[0]).toBeLessThan(0.2);
    expect(heights[20]).toBeGreaterThan(30);
    expect(beatsOf(one!, 0)).toEqual([]);
    expect(beatsOf(one!, -2)).toEqual([]);
  });
});
