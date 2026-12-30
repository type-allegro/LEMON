// The two large plans of the reference's story, by the names of their features, and plans that are made
// up, for the tests of the places and the lines.
import type { Tied } from "./places.ts";

/** `name < what it comes after`, one for each feature. */
export const plan = (...features: readonly string[]): Tied[] =>
  features.map((said) => {
    const [id, after] = said.split(" < ");
    return { id: id!, after: after ? after.split(", ") : [] };
  });

export const SHOP = plan(
  ...["가입", "로그인 < 가입", "주소록 < 로그인", "포인트 < 주소록"],
  ...["상품 등록", "상품 목록 < 상품 등록", "검색 < 상품 목록", "추천 < 검색"],
  ...["상품 상세 < 상품 등록", "리뷰 < 상품 상세", "장바구니 < 상품 상세", "주문서 < 장바구니"],
  ...["카드 결제 < 주문서", "간편 결제 < 주문서", "배송 조회 < 주문서", "주문 처리 < 주문서"],
  ...["환불 < 카드 결제", "정산 < 간편 결제", "주문 알림 < 배송 조회", "매출 통계 < 주문 처리"],
);
/** Those that are 72 high at 70 %. */
export const SHOP_TALL = new Set(["로그인", "배송 조회", "환불"]);

export const NOTES = plan(
  ...["글 저장", "글 고치기 < 글 저장", "고친 기록 < 글 고치기", "태그 검색 < 글 저장"],
  ...["검색 순서 < 태그 검색", "함께 쓰기 < 글 저장", "알림 < 함께 쓰기"],
);

/** Plans of every kind: the same number gives the same plan. */
export function madeUp(seed: number): { features: Tied[]; tall: ReadonlySet<string> } {
  let state = seed * 2_654_435_761 + 1;
  const below = (most: number) => {
    state = (Math.imul(state ^ (state >>> 15), 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) % most;
  };
  const count = 5 + below(28);
  /** How many features begin a plan, and how many each comes after. */
  const [begins, ties] = [1 + below(4), 1 + below(3)];
  const features = Array.from({ length: count }, (_, i): Tied => {
    const after = i < begins ? [] : Array.from({ length: 1 + below(ties) }, () => `f${below(i)}`);
    return { id: `f${i}`, after: [...new Set(after)] };
  });
  return { features, tall: new Set(features.map(({ id }) => id).filter(() => below(3) === 0)) };
}
