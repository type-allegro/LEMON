// The texts of work that was started in the app, as the timeline of Pro leads it (docs/inside.md section 3,
// docs/desktop.md 12.10 and 14.7), and of the conversation that is led there. What the workbench says of
// the same work is said with its texts (start.ts).
import type { Texts } from "../../shared/texts.ts";

export const timeWork = {
  "time.talk": ["Conversation", "대화"],
  "time.talk.all": ["Conversations of this project", "이 프로젝트의 대화"],
  "time.talk.lemon": ["In LEMON", "LEMON에서 진행 중"],
  "time.talk.none": ["No messages yet", "아직 메시지가 없습니다"],
  // The button that leads to it.
  "time.talk.message": ["Message", "메시지"],

  // The agent is told of an undo.
  "time.tell": ["Tell {agent}", "{agent}에 알리기"],
  "time.tell.undone": [
    "I undid the change “{name}”. Read its files again before you go on.",
    "“{name}” 변경을 되돌렸습니다. 이어서 하기 전에 파일을 다시 읽어 주세요.",
  ],
  "time.tell.part": [
    "I undid a part of the change “{name}”. Read its files again before you go on.",
    "“{name}” 변경의 일부를 되돌렸습니다. 이어서 하기 전에 파일을 다시 읽어 주세요.",
  ],
  "time.tell.sent": ["Told {agent}", "{agent}에 알렸습니다"],
} as const satisfies Texts;
