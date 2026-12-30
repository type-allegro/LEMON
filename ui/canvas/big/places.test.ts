// Where the features of a large plan stand (docs/canvas-timeline.md section 12): the rule gives the
// places of the reference for its two plans, and keeps the features of every other plan apart.
import { describe, expect, it } from "vitest";
import { placesOf, type Places, type Tied } from "./places.ts";
import { madeUp, NOTES, plan, SHOP } from "./testing.ts";

/** `[column, row]` of each feature. */
const said = ({ at }: Places) =>
  Object.fromEntries([...at].map(([id, { column, row }]) => [id, [column, row]]));
const of = (...features: readonly string[]) => said(placesOf(plan(...features)));

describe("the plans of the reference", () => {
  it("stand where SPEC.md chapter 17 has the shop", () => {
    const places = placesOf(SHOP);
    expect(said(places)).toEqual({
      ...{ 가입: [0, 0], 로그인: [0, 1], 주소록: [0, 2], 포인트: [0, 3] },
      ...{ "상품 등록": [2, 0], "상품 목록": [1, 1], 검색: [1, 2], 추천: [1, 3] },
      ...{ "상품 상세": [3, 1], 리뷰: [2, 2], 장바구니: [4, 2], 주문서: [4, 3] },
      ...{ "카드 결제": [2, 4], "간편 결제": [3, 4], "배송 조회": [4, 4], "주문 처리": [5, 4] },
      ...{ 환불: [2, 5], 정산: [3, 5], "주문 알림": [4, 5], "매출 통계": [5, 5] },
    });
    expect([places.columns, places.rows]).toEqual([6, 6]);
  });

  it("and the notes, a smaller one in the middle of the columns", () => {
    expect(said(placesOf(NOTES))).toEqual({
      ...{ "글 저장": [2, 0], "글 고치기": [1, 1], "태그 검색": [2, 1], "함께 쓰기": [3, 1] },
      ...{ "고친 기록": [1, 2], "검색 순서": [2, 2], 알림: [3, 2] },
    });
  });
});

describe("the row", () => {
  it("is one below the lowest feature it comes after", () => {
    const places = of("a", "b < a", "c < b", "d < a, c", "e");
    expect(Object.values(places).map(([, row]) => row)).toEqual([0, 1, 2, 3, 0]);
  });

  it("passes over a feature that is not there, itself and a circle", () => {
    expect(of("a < gone", "b < b", "c < d", "d < c", "e < d")).toMatchObject({
      ...{ a: [expect.anything(), 0], b: [expect.anything(), 0] },
    });
    const { at } = placesOf(plan("c < d", "d < c", "e < d"));
    expect(new Set([...at.values()].map(({ column, row }) => `${column} ${row}`)).size).toBe(3);
  });
});

describe("the column", () => {
  it("is that of the one above for a single feature, also for one that comes after two", () => {
    const { a, b } = of("a", "b < a", "x", "y", "z");
    expect(b![0]).toBe(a![0]);
    const places = of("a", "b < a", "c < a", "d < a", "e < b, c, d");
    expect(places.e![0]).toBe(places.c![0]);
  });

  it("gathers those that come after the same one below its middle", () => {
    const pair = of("a", "b < a", "c < a", "d < b", "e < c");
    expect([pair.b![0]! - pair.a![0]!, pair.c![0]! - pair.a![0]!]).toEqual([-1, 1]);
    const four = of("a", "b < a", "c < a", "d < a", "e < a");
    expect("bcde".split("").map((id) => four[id]![0]! - four.a![0]!)).toEqual([-2, -1, 1, 2]);
  });

  it("goes past the sixth only when a row needs it", () => {
    const wide = placesOf(plan("a", ..."bcdefghi".split("").map((id) => `${id} < a`)));
    expect(wide.columns).toBe(8);
    const deep = placesOf(
      plan("a", "b < a", "c < a", "d < b", "e < b", "f < c", "g < c", "h < f", "i < f"),
    );
    expect(deep.columns).toBe(6);
  });

  it("hangs on nothing but the features", () => {
    const more = SHOP.map((feature) => ({ ...feature, percent: 50, look: "doing" }));
    expect(placesOf(more)).toEqual(placesOf(SHOP));
    expect(placesOf([])).toEqual({ at: new Map(), columns: 6, rows: 0 });
  });
});

describe("every plan", () => {
  const plans: Tied[][] = Array.from({ length: 400 }, (_, seed) => madeUp(seed).features);

  it("has a place of its own for each feature, inside its columns and rows", () => {
    for (const features of plans) {
      const { at, columns, rows } = placesOf(features);
      const all = [...at.values()];
      expect(at.size).toBe(features.length);
      expect(new Set(all.map(({ column, row }) => `${column} ${row}`)).size).toBe(all.length);
      expect(all.every(({ column }) => column >= 0 && column < columns)).toBe(true);
      expect(all.every(({ row }) => row >= 0 && row < rows)).toBe(true);
    }
  });

  it("has each feature below all it comes after", () => {
    for (const features of plans) {
      const { at } = placesOf(features);
      for (const { id, after } of features)
        expect(at.get(id)!.row).toBe(Math.max(-1, ...after.map((one) => at.get(one)!.row)) + 1);
    }
  });
});
