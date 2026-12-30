// The texts of a plan of five features or more on the canvas of Lite (docs/canvas-timeline.md section
// 12). The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const canvasBig = {
  "canvas.big.done": [
    { one: "{done} of 1 feature done", other: "{done} of {count} features done" },
    "기능 {count}개 중 {done}개 완료",
  ],
  "canvas.big.ended": ["Map of a chat that has ended", "종료된 대화의 맵"],
  "canvas.big.map": ["Whole map", "전체 맵"],

  "canvas.big.filter": ["Filter", "필터"],
  "canvas.big.filter.all": ["All", "전부"],
  "canvas.big.filter.moving": ["Active", "진행 중인 항목"],
  "canvas.big.filter.mine": ["Needs your answer", "내 답이 필요한 것"],
} as const satisfies Texts;
