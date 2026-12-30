// The texts of the view of a request in the timeline of Pro (docs/design/canvas-timeline/SPEC.md 8.4).
// The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const timeAsk = {
  "time.ask.allow": ["If you allow", "허용하면"],
  "time.ask.deny": ["If you deny", "거부하면"],
  "time.ask.ends": ["Ends {time}", "예상 종료 {time}"],
  "time.ask.none": ["No estimate received", "예상을 받지 못함"],
  "time.ask.reason": ["Write a reason", "이유 적기"],

  // Whose the expected times are.
  "time.ask.by": ["Times are {agent}’s estimates", "시간은 {agent|이/가} 말한 예상"],
  "time.ask.plan": ["Times are the plan’s estimates", "시간은 계획의 예상"],
} as const satisfies Texts;
