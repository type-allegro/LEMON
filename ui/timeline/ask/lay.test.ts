import { describe, expect, it } from "vitest";
import type { Expected, Scene, SceneStep } from "../../scene/types.ts";
import type { Piece } from "../board/pieces.ts";
import {
  aheadOf,
  lanesOf,
  lineOf,
  placesOf,
  spanOf,
  topOf,
  type Ahead,
  type Standing,
} from "./lay.ts";

const MINUTE = 60_000;
const NOON = new Date(2026, 5, 1, 12, 0).getTime();
const min = (minutes: number) => NOON + minutes * MINUTE;

const piece = (id: string, from: number, to: number | null, more: Partial<Piece> = {}): Piece => ({
  ...{ id, look: "ahead", agent: null, step: id, name: id, named: true, file: null },
  ...{ from: min(from), to: to === null ? null : min(to), parts: [], faint: false, number: null },
  ...{ held: false, isNew: false, minutes: null, alike: false, ...more },
});
const work = (from: number, to: number | null) => piece(`w${from}`, from, to, { look: "work" });

// ---- what is expected ------------------------------------------------------------------------

type Told = Pick<Scene, "at" | "steps" | "calls" | "end">;
/** Steps by their name with the begin and the end that are expected, and the conversation. */
function scene(steps: Record<string, [number | null, number | null, string | null]>): Told {
  return {
    at: min(0),
    steps: Object.keys(steps).map((id) => ({ id, name: `step ${id}`, came: null }) as SceneStep),
    calls: [
      { id: "claude-code/1", agent: "claude-code" },
      { id: "codex/1", agent: "codex" },
    ] as unknown as Scene["calls"],
    end: {
      steps: Object.fromEntries(
        Object.entries(steps).map(([id, [begin, end, call]]) => [
          id,
          {
            ...{ why: "todo", behind: null, call },
            begin: begin === null ? null : min(begin),
            end: end === null ? null : min(end),
          } satisfies Expected,
        ]),
      ),
    } as unknown as Scene["end"],
  };
}
const times = (all: readonly Ahead[]) =>
  all.map(({ piece: { step, from, to } }) => [step, (from - NOON) / MINUTE, (to! - NOON) / MINUTE]);

describe("the steps that begin with the answer", () => {
  const told = scene({
    a: [1, 4, "claude-code/1"],
    b: [9, 15, "codex/1"],
    c: [4, 9, "claude-code/1"],
    other: [0, 30, "codex/1"],
  });

  it("are those that wait, by their begin, with their names and how long they take", () => {
    const all = aheadOf(told, ["a", "b", "c"], min(21));
    expect(times(all)).toEqual([
      ["a", 1, 4],
      ["c", 4, 9],
      ["b", 9, 15],
    ]);
    expect(
      all.map(({ piece: { name, minutes, agent } }) => [name, minutes! / MINUTE, agent]),
    ).toEqual([
      ["step a", 3, "claude-code"],
      ["step c", 5, "claude-code"],
      ["step b", 6, "codex"],
    ]);
  });

  it("leave out what nobody can tell the time of", () => {
    const known = scene({ a: [1, 4, null], b: [null, null, null], c: [4, null, null] });
    expect(times(aheadOf(known, ["a", "b", "c", "gone"], null))).toEqual([["a", 1, 4]]);
    expect(aheadOf({ ...known, end: null }, ["a"], null)).toEqual([]);
  });

  it("do not end behind the end that the row says, and none begins before now", () => {
    expect(times(aheadOf(told, ["a", "c", "b"], min(14)))).toEqual([
      ["a", 0, 3],
      ["c", 3, 8],
      ["b", 8, 14],
    ]);
    expect(times(aheadOf(told, ["a", "c"], min(2)))[0]).toEqual(["a", 0, 3]);
  });

  it("say whose they are where two have one name", () => {
    const alike = scene({ a: [1, 4, null], b: [4, 6, null], c: [6, 8, null] });
    (alike.steps[1] as { name: string }).name = alike.steps[0]!.name;
    expect(aheadOf(alike, ["a", "b", "c"], null).map(({ piece }) => piece.alike)).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe("the lanes of a row", () => {
  const ids = (lanes: Piece[][]) => lanes.map((lane) => lane.map(({ id }) => id));
  const by = (call: string | null, one: Piece): Ahead => ({ call, piece: one });

  it("have the work of the conversation and its steps first, and those of others below", () => {
    const lanes = lanesOf(
      [work(-10, 0)],
      [by("me", piece("a", 1, 4)), by("me", piece("b", 4, 9)), by("other", piece("c", 4, 6))],
      "me",
    );
    expect(ids(lanes)).toEqual([["w-10", "a", "b"], ["c"]]);
  });

  it("are as many as are needed for none to lie on another", () => {
    const ahead = [
      by("x", piece("a", 1, 5)),
      by("y", piece("b", 2, 6)),
      by("z", piece("c", 3, 7)),
      by("y", piece("d", 6, 9)),
      by(null, piece("e", 6, 8)),
    ];
    const lanes = lanesOf([], ahead, "me");
    // A conversation keeps its lane, and nothing stands in the one of who asks.
    expect(ids(lanes)).toEqual([[], ["a", "e"], ["b", "d"], ["c"]]);
    for (const lane of lanes)
      for (const [i, one] of lane.entries())
        if (i > 0) expect(one.from).toBeGreaterThanOrEqual(lane[i - 1]!.to!);
  });

  it("put a step of no conversation below when nobody is known to ask", () => {
    expect(ids(lanesOf([], [by(null, piece("a", 1, 5))], null))).toEqual([[], ["a"]]);
  });
});

// ---- the scale -------------------------------------------------------------------------------

describe("the time that is seen", () => {
  const course = { now: min(0), work: null, last: min(16), end: min(21), isOpen: true };
  const seen = (more: Partial<Parameters<typeof spanOf>[0]>, width = 1202) => {
    const { from, to } = spanOf({ ...course, ...more }, width);
    return [(from - NOON) / MINUTE, (to - NOON) / MINUTE];
  };

  it("is that of the reference: from 11 minutes before now, 40 minutes long", () => {
    expect(seen({ work: { from: min(-7), to: min(-2) } })).toEqual([-11, 29]);
  });

  it("begins early enough for the last work, however long the request waits", () => {
    expect(seen({ work: { from: min(-90), to: min(-60) } })[0]).toBe(-65);
    expect(seen({ work: { from: min(-62), to: min(-60) } })[0]).toBe(-62);
    expect(seen({ work: { from: min(-30), to: null } })[0]).toBe(-11);
  });

  it("ends behind the later of the ends", () => {
    // So wide that the words at the end have room in the three minutes behind it.
    expect(seen({ end: min(60) }, 2400)[1]).toBe(63);
    expect(seen({ last: min(70), end: min(60) }, 2400)[1]).toBe(73);
    expect(seen({ end: null, last: null })[1]).toBe(29);
  });

  it("leaves room for the words at the end", () => {
    for (const width of [500, 726, 1202]) {
      const { from, to } = spanOf({ ...course, end: min(600) }, width);
      expect(((to - min(600)) * width) / (to - from)).toBeGreaterThanOrEqual(61.9);
    }
  });

  it("ends with the last moment that is known when nothing can be expected", () => {
    expect(seen({ isOpen: false })).toEqual([-40, 0]);
    expect(seen({ isOpen: false, work: { from: min(-90), to: min(-60) } })).toEqual([-65, 0]);
  });
});

// ---- the places ------------------------------------------------------------------------------

const lanes = [
  [work(-7, -2), piece("wait", -2, null, { look: "asks" }), piece("a", 1, 4), piece("b", 4, 9)],
  [piece("c", 9, 15)],
];
/** In a window of the reference, 1440 x 900: the request is 202 px high. */
const stand = (more: Partial<Standing> & { width?: number; end?: number | null } = {}) => {
  const { width = 1440, isWide = width >= 1180, end = min(21), ...rest } = more;
  const isOpen = rest.lanes === undefined || end !== null;
  const course = { now: min(0), work: null, last: min(16), end, isOpen };
  return placesOf({
    ...{ scale: lineOf(course, width, isWide), now: min(0), end, lanes, height: 580, isWide },
    answers: [
      { width: 221, height: 36 },
      { width: 333, height: 36 },
    ],
    ...rest,
  });
};

describe("the places of the rows", () => {
  it("are those of the reference in its window", () => {
    const { lane, rows, left, isBelow, rule } = stand();
    expect({ lane, isBelow, left, rule }).toEqual({
      lane: 74,
      isBelow: false,
      left: 575,
      rule: 262,
    });
    expect(rows).toEqual([
      { top: 102, height: 153, answers: 95 },
      { top: 327, height: 153, answers: 95 },
    ]);
  });

  it("put the answers below the last lane where they would lie on a piece of another one", () => {
    const wide = {
      answers: [
        { width: 290, height: 36 },
        { width: 333, height: 36 },
      ],
    } as const;
    const { rows, isBelow } = stand(wide);
    expect(isBelow).toBe(true);
    expect(rows[0].answers).toBe(rows[0].height + 8);
    expect(rows[1].top).toBe(rows[0].top + rows[0].height + 58);
  });

  it("put them there where they would lie on the line of the end, and in every narrower window", () => {
    expect(stand({ lanes: [lanes[0]!], end: min(8) }).isBelow).toBe(true);
    expect(stand({ lanes: [lanes[0]!] }).isBelow).toBe(false);
    expect(stand({ lanes: [lanes[0]!], width: 1179 }).isBelow).toBe(true);
  });

  it("have lanes as high as there is room, and more than two when they are needed", () => {
    expect(stand({ height: 300 }).lane).toBe(44);
    expect(stand({ height: 440 }).lane).toBe(60);
    const four = stand({ lanes: [...lanes, [piece("d", 9, 12)], [piece("e", 9, 11)]] });
    expect(four.rows[0].height).toBe(topOf(four.lane, 4) - 5);
    expect(four.rows[1].height).toBe(topOf(four.lane, 2) - 5);
  });

  it("nothing lies on another thing, whatever size the answers have", () => {
    for (const height of [120, 300, 580, 1000])
      for (const width of [720, 900, 1179, 1180, 1440, 2400])
        for (const high of [36, 78, 170, 320]) {
          const answers = [
            { width: 300, height: high },
            { width: 333, height: high },
          ] as const;
          const at = stand({ height, width, answers });
          const [first, second] = at.rows;
          const end = first.top + first.answers + high;
          expect(at.rule).toBeGreaterThanOrEqual(end);
          expect(at.rule).toBeGreaterThan(first.top + first.height);
          expect(second.top).toBeGreaterThan(at.rule);
          // Below the pieces of the first lane, and inside of the view.
          expect(first.answers).toBeGreaterThan(at.lane);
          expect(second.answers).toBeGreaterThan(at.lane);
          expect(at.height).toBeGreaterThan(second.top + second.answers + high);
          expect(at.left + at.room).toBeLessThanOrEqual(width - 24);
        }
  });

  it("the answers begin with the first step to come, and clear of the line of now", () => {
    const line = lineOf(
      { now: min(0), work: null, last: min(16), end: min(21), isOpen: true },
      1440,
      true,
    );
    expect(stand().left).toBe(Math.round(line.at(min(1))));
    const early = [[piece("a", 0.1, 4)]];
    expect(stand({ lanes: early }).left).toBe(Math.round(line.at(min(0)) + 12));
    expect(stand({ lanes: [[]] }).left).toBe(Math.round(line.at(min(0)) + 12));
  });

  it("the answers stand before the line of now where there is no room behind it", () => {
    for (const width of [720, 1180, 1440]) {
      const { left, room } = stand({ lanes: [[work(-7, -2)]], end: null, width });
      expect(left).toBeGreaterThanOrEqual(24);
      expect(room).toBeGreaterThanOrEqual(336);
      expect(left + room).toBeLessThanOrEqual(width - 24 - 11);
    }
  });
});
