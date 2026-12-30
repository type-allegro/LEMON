// The small map of a large plan: what it shows of the plan, the part in view, and where a press leads.
import { describe, expect, it } from "vitest";
import { boxesOf, type BigLevel } from "./boxes.ts";
import { edgeOf, placeFor, seenOf } from "./map.ts";
import { placesOf } from "./places.ts";
import { SHOP, SHOP_TALL } from "./testing.ts";

const at = (level: BigLevel) => boxesOf(placesOf(SHOP), level, (id) => SHOP_TALL.has(id)).blocks;
const near = at(70);
const edge = edgeOf(near.values())!;
/** The board of a window of 1440 by 900 beside its panel, and of one of 1180 by 800. */
const [ROOM, SMALL] = [
  { width: 1102, height: 856 },
  { width: 842, height: 756 },
];

describe("the small map", () => {
  it("shows the part of the plane the reference has", () => {
    // Its view box counts from the title bar, which is 44 high.
    expect([edge.x, edge.y + 44, edge.w, edge.h]).toEqual([20, 130, 1130, 660]);
    expect(edgeOf([])).toBeNull();
  });

  it("draws the part in view only while some of the plan is not", () => {
    const seen = (place: { x: number; y: number }, room = ROOM) =>
      seenOf(near.values(), edge, 70, place, room);
    expect(seen({ x: 0, y: 0 })).toBeNull();
    expect(seen({ x: 0, y: 0 }, SMALL)).toEqual({ x: 24, y: 90, w: 818, h: 652 });
    expect(seen({ x: -400, y: -300 })).toEqual({ x: 400, y: 300, w: 746, h: 442 });
    // Nothing of the plan is in view.
    expect(seen({ x: 5000, y: 0 })).toBeNull();
  });

  it("draws the part in view at 35 % where that part stands at 70 %", () => {
    const far = at(35);
    const [{ x, y }, { x: left, y: top }] = [far.get("주문서")!, near.get("주문서")!];
    const seen = seenOf(far.values(), edge, 35, { x: -x, y: -y }, ROOM)!;
    expect(seen.x).toBeCloseTo(left, 0);
    expect(seen.y).toBeCloseTo(top);
  });

  it("leads to the place that was pressed, and beside the blocks to the nearest one", () => {
    const { x, y } = near.get("환불")!;
    expect(placeFor({ x, y }, near.values(), ROOM)).toEqual({ x: 551 - x, y: 428 - y });
    expect(placeFor({ x: -50, y: 9999 }, near.values(), ROOM)).toEqual({
      x: 551 - 36,
      y: 428 - 738,
    });
  });
});
