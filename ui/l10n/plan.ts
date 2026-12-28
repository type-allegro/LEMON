// The plan (chapter 8).
import type { Texts } from "../../shared/texts.ts";

export const plan = {
  "plan.refused.project": ["LEMON does not know this project.", "LEMON이 모르는 프로젝트입니다."],
  "plan.refused.unknown": ["This plan does not exist.", "이 계획을 찾을 수 없습니다."],
} as const satisfies Texts;
