// The texts for what a conversation of a paired computer did (docs/canvas-timeline.md section 15.2).
import type { Texts } from "../../shared/texts.ts";

export const farWork = {
  // A command that ran when its computer was read last. Whether it still runs nobody knows.
  "farWork.running": ["Running at {at}", "{at}에 실행 중"],
} as const satisfies Texts;
