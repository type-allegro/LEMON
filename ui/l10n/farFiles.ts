// The texts for the changes and the files of a paired computer (docs/canvas-timeline.md section 15.3).
// A long name of a computer is cut before it comes into a sentence.
import type { Texts } from "../../shared/texts.ts";

export const farFiles = {
  // The changes.
  "farFiles.open": ["Open file", "파일 열기"],
  "farFiles.missing": [
    "The changes on {computer} could not be read. {why}",
    "{computer}의 변경을 읽지 못했습니다. {why}",
  ],

  // What undoing one does. The computer whose files change is always named.
  "farFiles.undo.this": [
    "Undo only this change on {computer}",
    "{computer}에서 이 변경만 되돌리기",
  ],
  "farFiles.undo.files": [
    { one: "Undo {count} file on {computer}", other: "Undo {count} files on {computer}" },
    "{computer}에서 파일 {count}개 되돌리기",
  ],
  "farFiles.undo.away": [
    "You cannot undo while {computer} is not connected",
    "{computer|이/가} 연결되지 않은 동안에는 되돌릴 수 없습니다",
  ],
  "farFiles.undone": ["Undid 1 change on {computer}", "{computer}에서 변경 1개를 되돌렸습니다"],
  "farFiles.reapplied": [
    "Reapplied the change on {computer}",
    "{computer}에서 변경을 다시 적용했습니다",
  ],

  // A file there that is being edited.
  "farFiles.edit.away": [
    "{computer} is not connected. You can save when it is connected again.",
    "{computer|이/가} 연결되어 있지 않습니다. 다시 연결되면 저장할 수 있습니다.",
  ],
} as const satisfies Texts;
