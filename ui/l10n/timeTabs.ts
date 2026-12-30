// The texts of the tabs of the changes and of the saved answers in the timeline of Pro
// (docs/canvas-timeline.md). The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const timeTabs = {
  // Both tabs, at an earlier moment.
  "timeTabs.rewound": ["Rewound to {time}", "{time|으로/로} 되감음"],
  "timeTabs.now": ["Back to now", "지금으로"],

  // The changes.
  "timeTabs.changes": ["Changes", "변경"],
  "timeTabs.pause": ["Idle", "대기 중"],
  "timeTabs.tag.undone": ["Undone", "되돌림"],
  "timeTabs.apply": ["Apply to main", "main에 적용"],

  // What undoing one does.
  "timeTabs.undo.head": ["If you undo the {time} change", "{time} 변경을 되돌리면"],
  "timeTabs.undone.head": ["Change undone at {time}", "{time}에 되돌린 변경"],
  "timeTabs.undo.file": [
    "{file} will go back to before this change",
    "{file|이/가} 이 변경 전으로 돌아갑니다",
  ],
  "timeTabs.undo.files": [
    {
      one: "{count} file will go back to before this change",
      other: "{count} files will go back to before this change",
    },
    "파일 {count}개가 이 변경 전으로 돌아갑니다",
  ],
  "timeTabs.undo.this": ["Undo only this change", "이 변경만 되돌리기"],
  "timeTabs.undo.stays": [
    "The undo is saved as a change too, so you can reverse it.",
    "되돌린 것도 변경으로 남으므로 다시 되돌릴 수 있습니다.",
  ],
  "timeTabs.undo.own": [
    "Your own {time} edit is not touched.",
    "직접 고친 {time} 변경은 건드리지 않습니다.",
  ],
  "timeTabs.undo.away": [
    "You cannot undo while disconnected",
    "연결이 끊긴 동안에는 되돌릴 수 없습니다",
  ],
  "timeTabs.own": ["Your own edit", "직접 고친 것"],
  "timeTabs.own.note": [
    "You edited this yourself. LEMON does not touch these lines.",
    "직접 고친 것입니다. LEMON은 이 줄을 건드리지 않습니다.",
  ],
  "timeTabs.back": ["Back", "뒤로"],
  "timeTabs.undone": ["Undid 1 change", "변경 1개를 되돌렸습니다"],
  "timeTabs.reapply": ["Reapply", "다시 적용"],
  "timeTabs.reapplied": ["Reapplied the change", "변경을 다시 적용했습니다"],

  // The saved answers.
  "timeTabs.rules": ["Saved answers", "저장한 답"],
  "timeTabs.rules.add": ["Add", "추가"],
  "timeTabs.rules.save": ["Save", "저장"],
  "timeTabs.rules.field": ["Decision to keep", "지킬 결정 적기"],
  "timeTabs.rules.allowed": ["Allowed without asking", "묻지 않고 허용"],
  "timeTabs.rules.allowed.about": ["Things that do not need a question", "물어볼 필요 없는 일"],
  "timeTabs.rules.everywhere": ["{what}, in all projects", "{what}, 모든 프로젝트에서"],
  "timeTabs.rules.asks": ["Always asks", "항상 물어봄"],
  "timeTabs.rules.asks.about": ["Asks and waits for your answer", "묻고 답 대기"],
  "timeTabs.rules.kept": ["Decisions to keep", "지킬 결정"],
  "timeTabs.rules.kept.about": ["Decisions the agents read", "에이전트가 읽는 결정"],
  "timeTabs.rules.danger": ["Commands that cannot be undone", "되돌릴 수 없는 명령"],
  "timeTabs.rules.times": ["{count}x", "{count}번"],
  "timeTabs.rules.none": ["None yet", "아직 없음"],
  "timeTabs.rules.waits": ["Waiting for you", "내 답 대기"],
  "timeTabs.rules.waited": ["Time waited", "답 대기 시간"],
  "timeTabs.rules.locked": ["Always asks, cannot be removed", "늘 묻는 일이라 지울 수 없음"],
  "timeTabs.rules.remove": ["Remove {rule}", "{rule} 지우기"],
  "timeTabs.rules.removeIt": ["Remove", "지우기"],
  "timeTabs.rules.removed": ["Removed", "지웠습니다"],
  "timeTabs.rules.removed.asks": [
    "Removed. It will ask again next time",
    "지웠습니다. 다음부터 다시 묻습니다",
  ],
  "timeTabs.rules.restore": ["Restore", "복원"],
  "timeTabs.rules.added": ["Added", "추가했습니다"],
  "timeTabs.rules.known": ["Already there", "이미 있습니다"],
  "timeTabs.rules.note": [
    "Bars mark requests that passed without asking. Dots mark when a decision was written or confirmed.",
    "세로 막대는 묻지 않고 지나간 요청, 동그라미는 결정을 적거나 확인한 때입니다.",
  ],
} as const satisfies Texts;
