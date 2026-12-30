// The texts of the request cards of the canvas and the timeline (docs/canvas-timeline.md section 5).
// The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const cards = {
  // The first line of a card, and the rows behind it.
  "card.number": ["Request {number}", "{number}번 요청"],
  "card.differ": ["Two different answers", "두 답이 다름"],
  "card.now": ["just now", "방금"],
  "card.since": ["{time}", "{time}째"],
  "card.from": ["Requests from {project}", "{project}에서 온 요청"],
  "card.ask.look": ["How your answer changes the time", "답에 따라 달라지는 시간"],

  // What is known about a request.
  "card.says": ["Agent said", "에이전트 메시지"],
  "card.verified": ["Verified", "확인됨"],
  "card.row.connects": ["Connects to", "연결하는 곳"],
  "card.row.files": ["Files changed", "변경할 파일"],
  "card.row.changes": ["What changes", "변경할 내용"],
  "card.row.undo": ["To undo", "되돌리면"],
  "card.row.waiting": ["Steps waiting", "답 대기 단계"],
  "card.row.lines": ["Lines changed", "변경할 줄"],
  "card.row.tests": ["Tests", "테스트"],
  "card.row.file": ["File", "파일"],
  "card.waiting": [
    { one: "{count} step waiting", other: "{count} steps waiting" },
    "답 대기 단계 {count}개",
  ],
  "card.list.show": ["Show list", "목록 보기"],
  "card.list.hide": ["Hide list", "목록 접기"],
  "card.back": ["Back", "뒤로"],

  // Allowing the same kind from now on.
  "card.always": ["Always allow", "항상 허용"],
  "card.always.title": ["Stop asking for this kind", "같은 종류를 다시 묻지 않기"],
  "card.always.scope": ["Where the rule counts", "규칙을 적용할 곳"],
  "card.always.here": ["In this project", "이 프로젝트에서"],
  "card.always.everywhere": ["In all projects", "모든 프로젝트에서"],
  "card.always.text": [
    "Requests in {project} that match this rule are allowed right away.",
    "{project}에서 이 규칙에 맞는 요청은 바로 허용합니다.",
  ],
  "card.always.text.everywhere": [
    "Requests in any project that match this rule are allowed right away.",
    "모든 프로젝트에서 이 규칙에 맞는 요청은 바로 허용합니다.",
  ],
  "card.always.where": [
    "You can remove it in the settings, under Rules.",
    "설정의 규칙에서 지울 수 있습니다.",
  ],

  // Denying with a reason.
  "card.deny.title": ["Deny and send reason", "거부하고 이유 전하기"],
  "card.deny.text": [
    "A reason is optional. If you write one, the agent gets it word for word.",
    "이유는 적지 않아도 됩니다. 적으면 에이전트에게 그대로 전합니다.",
  ],
  "card.deny.label": ["Reason for denying", "거부하는 이유"],
  "card.deny.with": ["Deny with a reason", "이유와 함께 거부"],

  // A plan.
  "card.plan.size": ["{size}.", "{size}."],
  "card.plan.keeps": ["Decisions to keep", "지킬 결정"],
  "card.plan.keeping": [
    { one: "{count} decision to keep", other: "{count} decisions to keep" },
    "지킬 결정 {count}개",
  ],
  "card.plan.agents": ["Agents on this plan", "함께 일할 에이전트"],
  "card.plan.start": ["Start", "이대로 시작"],
  "card.plan.return": ["Send back with a reason", "이유를 적어 수정 요청"],
  "card.plan.text": [
    "Your note goes to the chat that made the plan. The new plan appears here.",
    "적은 말이 계획을 세운 대화로 갑니다. 새 계획이 오면 이 자리에 다시 표시됩니다.",
  ],
  "card.plan.label": ["Reason for sending it back", "수정 요청 이유"],

  // A result before it is applied.
  "card.apply.text": [
    {
      one: "The file goes in at once. No commit is made.",
      other: "{count} files go in at once. No commit is made.",
    },
    "파일 {count}개가 한 번에 들어갑니다. 커밋은 만들지 않습니다.",
  ],
  "card.apply.undo": ["Still one click after applying", "적용한 뒤에도 한 번에 됨"],
  "card.apply.look": ["Show code changes", "변경된 코드 보기"],

  // Two answers.
  "card.compare": ["Compare", "나란히 비교"],
  "card.own": ["Neither, write my own", "둘 다 아님, 직접 적기"],
  "card.own.text": [
    "An agent gets both answers and your note, and combines them.",
    "두 답과 적은 말을 에이전트에게 보내 하나로 병합합니다.",
  ],
  "card.own.label": ["Your own answer", "직접 적은 답"],
} as const satisfies Texts;
