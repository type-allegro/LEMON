// The texts of an earlier moment for the folder of a paired computer (docs/canvas-timeline.md section
// 15.5). What stands on the buttons there and what a host says has the words of this computer
// (`time.past` and `time.branch` of time.ts); these name the computer.
import type { Texts } from "../../shared/texts.ts";

export const farBack = {
  /** What a screen reader calls the part of a computer and its buttons. */
  "farBack.part": ["Going back on {computer}", "{computer}에서 되돌리기"],
  "farBack.go": ["Go back to here on {computer}", "{computer}에서 여기로 되돌리기"],
  "farBack.branch": ["New branch from here on {computer}", "{computer}에 여기서 새 브랜치"],
  "farBack.branch.busy": ["Making the branch on {computer}…", "{computer}에 브랜치를 만드는 중…"],

  // What came of a press. A long name of a computer is cut before it comes into a sentence.
  "farBack.went": [
    "Went back to {time} on {computer}",
    "{computer}에서 {time}의 모습으로 되돌렸습니다",
  ],
  "farBack.made": [
    "Made the branch {branch} on {computer}.",
    "{computer}에 {branch} 브랜치를 만들었습니다.",
  ],
  /** In the place of `Start a task here`. */
  "farBack.task": [
    "Work on this branch starts on {computer}.",
    "이 브랜치의 작업은 {computer}에서 시작합니다.",
  ],
} as const satisfies Texts;
