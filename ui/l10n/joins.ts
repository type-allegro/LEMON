// The texts of the projects whose conversations join by themselves (docs/inside.md section 4).
import type { Texts } from "../../shared/texts.ts";

export const joins = {
  "settings.joins": ["Connect new conversations", "새 대화 자동 연결"],
  "settings.joins.note": [
    "When on, new conversations connect by themselves. When off, only the ones you call.",
    "켜면 프로젝트의 새 대화가 자동으로 연결됩니다. 끄면 호출한 대화만 연결됩니다.",
  ],
  "settings.joins.of": ["Connect new conversations of {project}", "{project}: 새 대화 자동 연결"],
} as const satisfies Texts;
