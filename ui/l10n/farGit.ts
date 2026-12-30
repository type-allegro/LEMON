// The texts of git and of the check command for the folder of a paired computer (docs/inside.md section
// 9.3). All else in those parts has the words of this computer (git.ts), and a label names the other one.
import type { Texts } from "../../shared/texts.ts";

export const farGit = {
  /** What a screen reader calls a part, a project or a field there. */
  "farGit.part": ["{part} on {computer}", "{computer}의 {part}"],
  /** In the place of `Start a task for it`, below the files of a conflict there. */
  "farGit.clash.task": [
    "New tasks start only in the folders of this computer.",
    "새 작업은 이 컴퓨터의 폴더에서만 시작합니다.",
  ],
} as const satisfies Texts;
