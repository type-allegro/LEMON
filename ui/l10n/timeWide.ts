// The texts of the large timeline of Pro (docs/canvas-timeline.md section 13). The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const timeWide = {
  "time.wide.back": ["Show workbench", "워크벤치 보기"],
  "time.wide.finished": ["Finished at", "종료 시각"],
  "time.wide.why": ["Reason", "이유"],
  "time.wide.later": ["{count} min later", "{count}분 늦어짐"],
} as const satisfies Texts;
