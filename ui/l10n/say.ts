// The texts of the field that sends a conversation a message and of the buttons that pause it, stop it
// and go on with it (docs/inside.md section 3).
import type { Texts } from "../../shared/texts.ts";

export const say = {
  "say.message": ["Message", "메시지"],
  "say.to": ["Message to {agent}", "{agent}에 보낼 메시지"],
  "say.send": ["Send", "보내기"],
  "say.sent": ["Message sent", "메시지를 보냈습니다"],

  // What a message does now (`Call.reach`), said before the person sends it.
  "say.tool": [
    "{agent} reads it at its next tool call.",
    "{agent|이/가} 다음 도구 호출 때 읽습니다.",
  ],
  "say.turn": [
    "Sent when this turn ends. LEMON goes on with the conversation then.",
    "이 턴이 종료되면 보냅니다. 그때부터 LEMON이 대화를 이어 갑니다.",
  ],
  "say.takes": [
    "LEMON goes on with this conversation. Its terminal does not show what follows.",
    "LEMON이 이 대화를 이어 갑니다. 이후 내용은 터미널에 나오지 않습니다.",
  ],
  "say.unread": [
    "LEMON has not read this conversation yet.",
    "LEMON이 아직 이 대화를 읽지 못했습니다.",
  ],
  "say.past": [
    "This is an earlier moment. Messages are sent from the present.",
    "이전 시점의 화면입니다. 메시지는 지금 화면에서 보냅니다.",
  ],

  "say.pause": ["Pause", "일시 중지"],
  "say.pause.later": [
    "Pauses at the agent’s next tool call",
    "에이전트의 다음 도구 호출에서 일시 중지합니다",
  ],
  "say.stop": ["Stop", "중지"],
  "say.stop.later": [
    "Stops at the agent’s next tool call",
    "에이전트의 다음 도구 호출에서 중지합니다",
  ],
  "say.stopping": ["Stopping…", "중지하는 중…"],
  "say.continue": ["Continue", "계속"],
  "say.goOn": ["Go on here", "여기서 이어 가기"],

  "say.paused": ["Paused", "일시 중지됨"],
  "say.inLemon": ["In LEMON", "LEMON에서 진행 중"],

  "say.ask": ["Stop this work?", "이 작업을 중지할까요?"],
  "say.ask.lost": [
    {
      one: "The changes in the copy {copies} are deleted.",
      other: "The changes in the copies {copies} are deleted.",
    },
    "워크트리 {copies}의 변경이 지워집니다.",
  ],
  "say.ask.unknown": ["The changes in its copy are deleted.", "워크트리에 있는 변경이 지워집니다."],
  "say.ask.cancel": ["Cancel", "취소"],
} as const satisfies Texts;
