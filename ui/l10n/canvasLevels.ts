// The texts of the other levels of the zoom on the canvas of Lite (docs/canvas-timeline.md section
// 12). The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const canvasLevels = {
  "canvas.deep.result": ["Result", "결과"],
  "canvas.deep.passed": ["Passed", "통과"],
  "canvas.deep.passedOf": ["{passed} of {total} passed", "{total}개 중 {passed}개 통과"],
  "canvas.deep.failed": ["Failed", "실패"],
  "canvas.deep.running": ["Running", "실행 중"],
  "canvas.deep.untold": ["Result unknown", "결과 알 수 없음"],
} as const satisfies Texts;
