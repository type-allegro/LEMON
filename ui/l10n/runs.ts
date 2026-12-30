// What the host says of work that two agents do at the same time (sections 7.14 and 12.10).
import type { Texts } from "../../shared/texts.ts";

export const runs = {
  "ask.title.which": ["Which {name}?", "어느 {name|을/를} 쓸까요?"],
  "ask.title.whichGives": ["What should {input} give?", "{input|은/는} 무엇이어야 하나요?"],

  // Why two versions cannot be compared.
  "compare.refused.ended": [
    "This work has ended, and its versions are gone.",
    "이 작업은 종료되었고 두 버전은 남아 있지 않습니다.",
  ],
  "compare.refused.file": [
    "There are no two versions of {path} to choose from.",
    "{path}에는 고를 버전이 없습니다.",
  ],
  "compare.refused.run": ["LEMON does not know this work.", "LEMON에 없는 작업입니다."],
} as const satisfies Texts;
