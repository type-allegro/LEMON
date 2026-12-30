// The texts of Lite: the map, its header, the narrow window and the start (docs/desktop.md chapter 11).
import type { Texts } from "../../shared/texts.ts";

export const lite = {
  "lite.plan": ["Plan", "계획"],
  "lite.requests": ["Requests", "요청"],
  "lite.fit": ["Show the whole map", "전체 보기"],

  "lite.head.progress": ["Progress", "진행률"],
  "lite.head.estimate": ["estimate", "추정"],
  "lite.head.done": ["done", "완료"],
  // The reason is a text of the agent: no Korean ending can be put on it.
  "lite.head.fell": ["Was {before, percent}, {reason}", "{before, percent}에서 내려감: {reason}"],
  "lite.head.fellOnly": ["Was {before, percent}", "{before, percent}에서 내려감"],
  "lite.head.noPlan": ["No plan", "계획 없음"],
  "lite.head.noSteps": ["No steps left", "남은 단계 없음"],
  "lite.head.replaced": ["New plan, in place of “{title}”", "“{title}” 대신 새로 세운 계획"],
  "lite.head.goesOn": ["Still at work: {agents}", "아직 작업 중: {agents}"],
  "lite.reading": ["Reading the conversation, {part, percent}", "대화를 읽는 중, {part, percent}"],

  "lite.goal": ["Ready", "완료"],
  "lite.goal.version": ["{version} ready", "{version} 완료"],
  "lite.waiting": ["Waiting", "답 대기"],
  "lite.stopped": ["Stopped", "중지됨"],
  "lite.added": ["Added", "추가"],
  "lite.building": ["building", "구현 중"],
  "lite.seeCode": ["See the code in Pro", "Pro에서 코드 보기"],

  "lite.state.todo": ["to do", "시작 전"],
  "lite.state.doing": ["in progress", "진행 중"],
  "lite.state.share": ["in progress, {part, percent}", "진행 중, {part, percent}"],
  "lite.state.done": ["done", "완료"],
  "lite.state.waiting": ["waits for you", "답 대기"],
  "lite.state.dropped": ["dropped", "제외한 단계"],

  // What an agent without a plan does: never a name of a file.
  "lite.does.read": ["Reading files", "파일 읽는 중"],
  "lite.does.edit": ["Changing files", "파일 변경 중"],
  "lite.does.check": ["Running checks", "검사 실행 중"],
  "lite.does.run": ["Running a command", "명령 실행 중"],

  "lite.asks.tool": ["Asks for permission", "권한 요청"],
  "lite.asks.install": ["Asks to install a package", "패키지 설치 요청"],
  "lite.asks.command": ["Asks to run a command", "명령 실행 요청"],
  "lite.asks.deleteFolder": ["Asks to delete a folder", "폴더 삭제 요청"],
  "lite.asks.delete": ["Asks to delete files", "파일 삭제 요청"],
  "lite.asks.edit": ["Asks to change files", "파일 수정 요청"],
  "lite.asks.network": ["Asks for network access", "네트워크 연결 요청"],
  "lite.asks.questions": [
    {
      one: "Asks a question",
      "=2": "Asks two questions",
      "=3": "Asks three questions",
      "=4": "Asks four questions",
      other: "Asks {count} questions",
    },
    {
      "=1": "한 가지를 묻는 중",
      "=2": "두 가지를 묻는 중",
      "=3": "세 가지를 묻는 중",
      "=4": "네 가지를 묻는 중",
      other: "{count}가지를 묻는 중",
    },
  ],
  "lite.asks.there": ["Asking in {agent}", "{agent}에서 묻는 중"],
  "lite.asks.plan": ["Asks to start with a plan", "계획대로 시작할지 묻는 중"],
  "lite.asks.apply": ["Asks to apply the changes", "변경 적용 요청"],
  "lite.asks.applyTo": ["Asks to apply to {branch}", "{branch} 적용 요청"],
} as const satisfies Texts;
