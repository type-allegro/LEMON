import { describe, expect, it } from "vitest";
import { BOARD, boardOf, placesOf, riseOf, type Given } from "./places.ts";

const NOTHING: Given = { width: 1440, now: 780, cards: [], other: null, isProposed: false };
const of = (given: Partial<Given>) => placesOf({ ...NOTHING, ...given });

describe("the cards of the large timeline", () => {
  it("stand at the right edge, 8 px from each other, as wide as the window lets them", () => {
    const two = { cards: ["plain", "plain"] } as const;
    expect(of(two).asks).toEqual({ x: 792, width: 308 });
    expect(of({ ...two, width: 1179 }).asks).toEqual({ x: 563, width: 292 });
    expect(of({ ...two, width: 859 }).asks).toEqual({ x: 283, width: 272 });
    expect(of({ cards: ["plain"] }).asks).toEqual({ x: 1108, width: 308 });
  });

  it("give a plan alone its own width, and less in a small window", () => {
    expect(of({ cards: ["plan"] }).asks!.width).toBe(520);
    expect(of({ cards: ["plan"], width: 830 }).asks!.width).toBe(520);
    expect(of({ cards: ["plan"], width: 800 }).asks!.width).toBe(490);
    expect(of({ cards: ["plan", "plain"] }).asks!.width).toBe(308);
  });

  it("give what cannot be undone the room right of now, within bounds, while it is alone", () => {
    const large = (now: number) => of({ cards: ["large"], now }).asks!.width;
    expect(large(980)).toBe(406);
    expect(large(300)).toBe(440);
    expect(large(1400)).toBe(380);
    expect(of({ cards: ["large", "plain"], now: 980 }).asks!.width).toBe(308);
  });

  it("leave their place to what happened when nothing is asked", () => {
    expect(of({ other: "panel" }).asks).toEqual({ x: 976, width: 440 });
    expect(of({ other: "changed", now: 980 }).asks).toEqual({ x: 1004, width: 412 });
    expect(of({ other: "changed", now: 600 }).asks!.width).toBe(540);
    expect(of({ other: "changed", width: 1000, now: 980 }).asks!.width).toBe(460);
    expect(of({}).asks).toBeNull();
  });
});

describe("the small picture of the whole time", () => {
  it("is drawn only where the room left of the cards is more than 260", () => {
    expect(of({ cards: ["plain", "plain"] }).over).toBe(466);
    // The first card begins at 302 + 261 and at 302 + 260.
    expect(of({ cards: ["plain"], width: 895 }).over).toBe(277);
    expect(of({ cards: ["plain"], width: 879 }).over).toBe(261);
    expect(of({ cards: ["plain"], width: 878 }).over).toBeNull();
    expect(of({ width: 860 }).over).toBe(466);
    expect(of({ cards: ["plain", "plain"], width: 1180 }).over).toBeNull();
  });

  it("is not drawn while the plan waits for its answer", () => {
    expect(of({ isProposed: true }).over).toBeNull();
  });
});

describe("the end", () => {
  it("stands below the percentage where a card takes its place, and small beside two", () => {
    expect(of({ cards: ["plain"] }).end).toEqual({ x: 262, y: 152 });
    expect(of({ width: 1000 }).end).toEqual({ x: 262, y: 152 });
    expect(of({ width: 1000, cards: ["plain"] }).end).toEqual({ x: 24, y: 161 });
    expect(of({ width: 1000, other: "changed" }).end).toEqual({ x: 24, y: 161 });
    const small = of({ width: 859, cards: ["plain", "plain"] });
    expect(small.end).toEqual({ x: 24, y: 96 });
    expect(small.isTiny).toBe(true);
    expect(of({ width: 860, cards: ["plain", "plain"] }).isTiny).toBe(false);
    // The first card begins at 244.
    expect(of({ width: 860, cards: ["plain", "plain"] }).left).toBe(232);
  });
});

describe("the line of now", () => {
  it("begins at the top, and right above the scale where it would cross the head", () => {
    const { clear } = of({ cards: ["plain", "plain"] });
    expect(clear).toBe(756);
    expect(riseOf(780, BOARD, clear, 442)).toBe(BOARD - 16);
    expect(riseOf(700, BOARD, clear, 442)).toBe(18);
    expect(riseOf(780, 240, clear, 442)).toBe(224);
    // Without the small picture the end is in its way.
    const free = of({ isProposed: true }).clear;
    expect(riseOf(480, BOARD, free, 442)).toBe(18);
    expect(riseOf(520, BOARD, free, 442)).toBe(BOARD - 16);
    expect(riseOf(520, BOARD, free, 500)).toBe(18);
  });
});

describe("the board", () => {
  it("begins below the cards, and gives higher ones their room", () => {
    expect(boardOf([], 804)).toBe(BOARD);
    // The heights of the cards of the reference.
    for (const height of [145, 186, 194, 197]) expect(boardOf([height], 804)).toBe(BOARD);
    expect(boardOf([186, 213], 804)).toBe(235);
  });

  it("keeps the height of a low window", () => {
    expect(boardOf([500], 804)).toBe(522);
    expect(boardOf([700], 804)).toBe(608);
    expect(boardOf([260], 404)).toBe(BOARD);
  });
});
