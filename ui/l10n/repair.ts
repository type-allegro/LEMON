// The texts of the repairs (docs/inside.md section 10, `Repairs (37)`): a settings file of an agent that
// could not be written, and an older LEMON that does not end.
import type { Texts } from "../../shared/texts.ts";

export const repair = {
  "repair.writable": ["Make it writable", "쓸 수 있게 바꾸기"],
  "repair.open": ["Open it", "파일 열기"],
  "repair.line": ["Line {line}.", "{line}번째 줄."],
  "repair.connecting": ["Saved. Connecting {agent}…", "저장했습니다. {agent} 연결 중…"],
  "repair.connected": [
    "Saved. {agent} is connected.",
    "저장했습니다. {agent|이/가} 연결되었습니다.",
  ],
  "repair.others": [
    {
      one: "Saved. Another file of {agent} could not be written.",
      other: "Saved. {count} other files of {agent} could not be written.",
    },
    "저장했습니다. {agent}의 다른 파일 {count}개를 쓰지 못했습니다.",
  ],

  "repair.end": ["End it", "종료"],
  "repair.end.title": ["End the older LEMON?", "이전 버전의 LEMON을 종료할까요?"],
  "repair.end.process": ["{name}, process {process}", "{name}, 프로세스 {process}"],
  "repair.end.running": [
    {
      one: "One task that was started in the app still runs there. It ends with it.",
      other: "{count} tasks that were started in the app still run there. They end with it.",
    },
    "앱에서 시작한 작업 {count}개가 진행 중입니다. 함께 종료됩니다.",
  ],
  "repair.end.none": [
    "No task that was started in the app runs there.",
    "앱에서 시작해 진행 중인 작업은 없습니다.",
  ],
  "repair.end.unknown": [
    "It does not say whether tasks that were started in the app still run there. Those that do end with it.",
    "앱에서 시작한 작업이 진행 중인지 알 수 없습니다. 진행 중인 작업은 함께 종료됩니다.",
  ],
} as const satisfies Texts;
