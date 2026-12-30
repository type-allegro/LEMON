// The blocks and the lines of a large plan in pixels: those of the reference, and what holds for every
// plan at both levels.
import { describe, expect, it } from "vitest";
import { bottom, right, type Box } from "../world/layout.ts";
import { aroundOf, boxesOf, onMap, type BigLevel } from "./boxes.ts";
import { linesOf, routesOf, type Route } from "./lines.ts";
import { placesOf } from "./places.ts";
import { madeUp, plan, SHOP, SHOP_TALL } from "./testing.ts";

const LEVELS: readonly BigLevel[] = [70, 35];
const drawn = (features: ReturnType<typeof plan>, level: BigLevel, tall = new Set<string>()) => {
  const places = placesOf(features);
  const { blocks } = boxesOf(places, level, (id) => tall.has(id));
  return { blocks, routes: routesOf(features, places, blocks, level) };
};
const wayOf = (routes: readonly Route[], from: string, to: string) =>
  routes
    .find((one) => one.from === from && one.to === to)
    ?.points.map(({ x, y }) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]);

/** The blocks a line runs through or touches, but for the two it joins. */
const hits = ({ points, from, to }: Route, blocks: ReadonlyMap<string, Box>) =>
  points.slice(1).flatMap((end, i) => {
    const start = points[i]!;
    const [x1, x2] = [Math.min(start.x, end.x), Math.max(start.x, end.x)];
    const [y1, y2] = [Math.min(start.y, end.y), Math.max(start.y, end.y)];
    return [...blocks].flatMap(([id, box]) => {
      // It leaves the one at its lower edge and ends at the upper edge of the other.
      const by = id === from || id === to ? 0.01 : -1;
      const isOn =
        x1 < right(box) - by && x2 > box.x + by && y1 < bottom(box) - by && y2 > box.y + by;
      return isOn ? [`${from} > ${to} on ${id}`] : [];
    });
  });

describe("the blocks", () => {
  const places = placesOf(SHOP);

  it("stand at 70 % where SPEC.md chapter 17 has them", () => {
    const { blocks, width, height } = boxesOf(places, 70, (id) => SHOP_TALL.has(id));
    // The reference counts from the title bar, which is 44 high.
    const said = (id: string) => {
      const { x, y, w, h } = blocks.get(id)!;
      return [x, y + 44, w, h];
    };
    expect(["가입", "로그인", "상품 목록", "리뷰"].map(said)).toEqual([
      ...[
        [36, 170, 158, 46],
        [36, 278, 158, 72],
      ],
      ...[
        [212, 278, 158, 46],
        [392, 386, 158, 46],
      ],
    ]);
    expect(["환불", "배송 조회", "매출 통계"].map(said)).toEqual([
      [392, 710, 158, 72],
      [752, 602, 158, 72],
      [932, 710, 158, 46],
    ]);
    expect([width, height]).toEqual([1126, 774]);
    expect(aroundOf(blocks.values())).toEqual({ x: 36, y: 126, w: 1054, h: 612 });
  });

  it("are all as high as each other at 35 %, and nearer", () => {
    const { blocks } = boxesOf(places, 35, (id) => SHOP_TALL.has(id));
    const [first, second, third] = ["로그인", "상품 목록", "검색"].map((id) => blocks.get(id)!);
    expect([first!.w, first!.h, blocks.get("상품 목록")!.h]).toEqual([96, 26, 26]);
    expect(third!.y - second!.y).toBe(58);
    expect(blocks.get("상품 상세")!.x - second!.x).toBeCloseTo(2 * 111.6);
  });

  it("lie on the small map where they stand at 70 %", () => {
    const [near, far] = [boxesOf(places, 70, () => false), boxesOf(places, 35, () => false)];
    for (const [id, box] of near.blocks) {
      const { x, y } = onMap(far.blocks.get(id)!, 35);
      expect(Math.abs(x - box.x)).toBeLessThan(0.01);
      expect(y).toBeCloseTo(box.y);
    }
    expect(aroundOf([])).toBeNull();
  });
});

describe("the lines of the reference", () => {
  it("run across 24 above a row at 70 %, and 10 at 35 %", () => {
    const near = drawn(SHOP, 70, SHOP_TALL).routes;
    expect(near).toHaveLength(18);
    expect(wayOf(near, "가입", "로그인")).toEqual([
      [115, 172],
      [115, 234],
    ]);
    expect(wayOf(near, "주문서", "카드 결제")).toEqual([
      ...[
        [831, 496],
        [831, 534],
      ],
      ...[
        [471, 534],
        [471, 558],
      ],
    ]);
    const far = drawn(SHOP, 35).routes;
    expect(wayOf(far, "상품 등록", "상품 목록")!.map(([, y]) => y)).toEqual([158, 180, 180, 190]);
  });

  it("are drawn as the feature they lead to, the yellow one over the others", () => {
    const places = placesOf(SHOP);
    const { blocks } = boxesOf(places, 70, () => false);
    const lines = linesOf(SHOP, places, blocks, 70, (id) => ({
      ...{ look: id === "상품 목록" ? "held" : "done", agent: null },
    }));
    expect(lines.at(-1)).toMatchObject({ id: "상품 등록-상품 목록", look: "held" });
    expect(lines.at(-1)!.end).toEqual({ x: 291, y: 234 });
  });
});

describe("a line that passes rows", () => {
  it("goes down the column of one of both where that is free", () => {
    // What comes after two of different rows: the nearer one it stands below, the other one above.
    const { routes, blocks } = drawn(plan("a", "x", "b < x", "c < b", "d < a, c"), 70);
    expect(routes.flatMap((route) => hits(route, blocks))).toEqual([]);
    const way = wayOf(routes, "a", "d")!;
    expect(new Set(way.map(([x]) => x)).size).toBe(2);
  });

  it("says nothing that follows from others", () => {
    const { routes } = drawn(plan("a", "b < a", "c < a, b"), 70);
    expect(routes.map(({ from, to }) => `${from}${to}`)).toEqual(["ab", "bc"]);
  });
});

describe("every plan", () => {
  it.each(LEVELS)("has no block on another one and no line through a block at %i %", (level) => {
    for (let seed = 0; seed < 400; seed++) {
      const { features, tall } = madeUp(seed);
      const { blocks, routes } = drawn(features, level, new Set(tall));
      const all = [...blocks.values()];
      const touching = all.filter((one, i) =>
        all
          .slice(i + 1)
          .some(
            (two) =>
              one.x < right(two) + 8 &&
              two.x < right(one) + 8 &&
              one.y < bottom(two) + 8 &&
              two.y < bottom(one) + 8,
          ),
      );
      expect(touching).toEqual([]);
      expect(routes.flatMap((route) => hits(route, blocks))).toEqual([]);
    }
  });

  it.each(LEVELS)("has lines of two features apart where they run across at %i %", (level) => {
    for (let seed = 0; seed < 400; seed++) {
      const { features, tall } = madeUp(seed);
      const { routes } = drawn(features, level, new Set(tall));
      const ways = routes.flatMap(({ from, to, points }) =>
        points.slice(1).flatMap((end, i) => {
          const start = points[i]!;
          if (Math.abs(start.y - end.y) > 0.01) return [];
          return [{ from, to, y: end.y, a: Math.min(start.x, end.x), b: Math.max(start.x, end.x) }];
        }),
      );
      const same = ways.filter((one, i) =>
        ways
          .slice(i + 1)
          .some(
            (two) =>
              one.from !== two.from &&
              Math.abs(one.y - two.y) < 0.5 &&
              one.a < two.b - 1 &&
              two.a < one.b - 1,
          ),
      );
      expect(same).toEqual([]);
    }
  });
});
