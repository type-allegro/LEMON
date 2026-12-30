import { describe, expect, it } from "vitest";
import { crosses, waysOf, type Box, type Given, type Goal } from "./ways.ts";

const card = (x: number, width = 308, height = 186): Box => ({ x, y: 12, width, height });
const asks = (x: number, y: number): Goal => ({ about: "asks", x, y });
/** The head at 1440 px: the percentage, the small picture and the end. */
const HEAD: Box[] = [
  { x: 24, y: 24, width: 170, height: 126 },
  { x: 262, y: 18, width: 466, height: 134 },
  { x: 262, y: 152, width: 181, height: 22 },
];
const of = (given: Partial<Given> & Pick<Given, "cards">) =>
  waysOf({ now: 770, begin: 214, scale: 208, keep: HEAD, ...given });

describe("the lines from the cards to the pieces", () => {
  it("leave the first card at its side and the second one below, each to its row", () => {
    const [first, second] = of({
      cards: [
        { box: card(792), goal: asks(770, 298) },
        { box: card(1108), goal: asks(770, 402) },
      ],
    });
    expect(first).toEqual([
      [792, 56],
      [778, 56],
      [778, 298],
      [770, 298],
    ]);
    expect(second).toEqual([
      [1148, 198],
      [1148, 206],
      [786, 206],
      [786, 402],
      [770, 402],
    ]);
  });

  it("leave below where there is no room right of now", () => {
    const [way] = of({ now: 800, cards: [{ box: card(792), goal: asks(800, 298) }] });
    expect(way).toEqual([
      [832, 198],
      [832, 202],
      [808, 202],
      [808, 298],
      [800, 298],
    ]);
  });

  it("leave below where they would cross the head", () => {
    const [way] = of({ now: 500, cards: [{ box: card(1108), goal: asks(500, 298) }] });
    expect(way![0]).toEqual([1148, 198]);
    expect(crosses(way!, HEAD)).toBe(false);
  });

  it("leave a card that reaches down to the scale right above it", () => {
    const [way] = of({ now: 500, cards: [{ box: card(976, 440, 197), goal: asks(500, 298) }] });
    expect(way!.slice(0, 2)).toEqual([
      [976, 202],
      [508, 202],
    ]);
  });

  it("run above the scale of a board that made room for a high card", () => {
    const [way, second] = of({
      now: 700,
      scale: 246,
      cards: [
        { box: card(632, 308, 224), goal: asks(700, 320) },
        { box: card(948), goal: asks(700, 420) },
      ],
    });
    expect(way![1]).toEqual([672, 240]);
    expect(second![1]).toEqual([988, 244]);
    const [alone] = of({
      now: 500,
      scale: 246,
      cards: [{ box: card(976, 440, 224), goal: asks(500, 320) }],
    });
    expect(alone![0]).toEqual([976, 232]);
  });

  it("run below the times of the scale where a card covers it", () => {
    const [, second] = of({
      cards: [
        { box: card(792, 308, 230), goal: null },
        { box: card(1108), goal: asks(770, 402) },
      ],
    });
    expect(second!.slice(0, 3)).toEqual([
      [1148, 198],
      [1148, 250],
      [786, 250],
    ]);
    const [, low] = of({
      cards: [
        { box: card(792, 308, 200), goal: null },
        { box: card(1108), goal: asks(770, 402) },
      ],
    });
    expect(low!.slice(0, 3)).toEqual([
      [1148, 198],
      [1148, 240],
      [786, 240],
    ]);
  });

  it("go to the first step of a plan from the left", () => {
    const [way] = of({
      now: 238,
      keep: [HEAD[0]!, { x: 262, y: 152, width: 181, height: 22 }],
      cards: [{ box: card(896, 520, 145), goal: { about: "plan", x: 240, y: 298 } }],
    });
    expect(way).toEqual([
      [896, 56],
      [234, 56],
      [234, 298],
      [240, 298],
    ]);
    // Later the end stands in the way, and the line runs below it.
    const [later] = of({
      now: 330,
      keep: [HEAD[0]!, HEAD[2]!],
      cards: [{ box: card(896, 520, 145), goal: { about: "plan", x: 332, y: 298 } }],
    });
    expect(later![1]).toEqual([936, 202]);
    expect(crosses(later!, HEAD)).toBe(false);
  });

  it("go to the first new step of a changed plan beside its card", () => {
    const [way] = of({
      now: 980,
      cards: [{ box: card(1004, 412, 197), goal: { about: "changed", x: 1100, y: 500 } }],
    });
    expect(way).toEqual([
      [1004, 82],
      [992, 82],
      [992, 500],
      [1100, 500],
    ]);
  });

  it("are not there for a card without a piece, or over a card that covers the row", () => {
    expect(of({ cards: [{ box: card(792), goal: null }] })).toEqual([null]);
    const covered = { box: card(760, 308, 300), goal: asks(770, 298) };
    expect(of({ cards: [covered] })).toEqual([null]);
  });

  it("do not run through the names", () => {
    const [way] = of({
      now: -400,
      cards: [{ box: card(896), goal: { about: "plan", x: 214, y: 298 } }],
      keep: [],
    });
    expect(way![1]![0]).toBe(208);
  });
});
