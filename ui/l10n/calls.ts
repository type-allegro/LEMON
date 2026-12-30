// Projects and the conversations that called LEMON (docs/desktop.md chapters 5 and 6).
import type { Texts } from "../../shared/texts.ts";

export const calls = {
  "app.refused.unknownProject": [
    "This project is not in LEMON any more.",
    "이 프로젝트는 이제 LEMON에 없습니다.",
  ],
  "app.refused.workRuns": [
    "Work that was started in LEMON is not finished in this project. Stop it, or apply or discard its changes first.",
    "이 프로젝트에 LEMON에서 시작한 작업이 완료되지 않고 남아 있습니다. 먼저 작업을 중지하거나 변경을 적용하거나 버리십시오.",
  ],
  "call.refused.unknown": [
    "This conversation is not in LEMON any more.",
    "이 대화는 이제 LEMON에 없습니다.",
  ],
} as const satisfies Texts;
