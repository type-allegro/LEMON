// The texts of the canvas of Lite (docs/canvas-timeline.md).
// The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const canvas = {
  "canvas.board": ["Plan map", "계획 맵"],
  "canvas.board.empty": ["Empty map", "빈 맵"],

  "canvas.plan.started": [
    { one: "Started {time}, 1 step", other: "Started {time}, {count} steps" },
    "{time} 시작, 단계 {count}개",
  ],
  "canvas.plan.arrived": [
    { one: "Arrived {time}, 1 step", other: "Arrived {time}, {count} steps" },
    "{time} 도착, 단계 {count}개",
  ],
  "canvas.plan.changed": [
    { one: "Changed {time}, 1 step", other: "Changed {time}, {count} steps" },
    "{time}에 변경됨, 단계 {count}개",
  ],

  "canvas.step.justNow": ["just now", "방금"],
  "canvas.step.passed": [{ one: "1 passed", other: "{count} passed" }, "{count}개 통과"],
  "canvas.step.stopped": ["Stopped at {time}", "{time}에 중지됨"],
  "canvas.step.waits": ["Waiting {count} min", "답 대기 {count}분"],
  "canvas.step.waitsNow": ["Waiting, just now", "답 대기, 방금"],
  "canvas.step.install": ["Install request", "패키지 설치 요청"],
  "canvas.step.delete": ["Delete request", "파일 지우기 요청"],
  "canvas.step.request": ["Request {number}", "{number}번 요청"],

  "canvas.end.around": ["Ends around {time}", "{time}쯤 종료"],
  "canvas.end.at": ["Ended {time}", "{time}에 종료"],
  "canvas.end.unknown": ["End time unknown", "예상 종료를 알 수 없음"],
  "canvas.end.ready": [
    { one: "1 test passes, not applied yet", other: "{count} tests pass, not applied yet" },
    "테스트 {count}개 통과, 적용 전",
  ],
  "canvas.end.applied": ["Applied at {time}", "{time}에 적용"],
  "canvas.end.appliedTo": ["Applied to {branch} at {time}", "{time}에 {branch}에 적용"],

  "canvas.percent.asOf": ["As of {time}", "{time}에 받은 값"],
  "canvas.percent.notStarted": ["Not started", "아직 시작하지 않음"],
  "canvas.percent.done": [
    { one: "{done} of 1 step done", other: "{done} of {count} steps done" },
    "단계 {count}개 중 {done}개 완료",
  ],
  "canvas.percent.fell": ["Down from {value}%", "{value}%에서 내려감"],
  "canvas.percent.undone": [
    { one: "Was {value}%, 1 step undone", other: "Was {value}%, {count} steps undone" },
    "{value}%에서 단계 {count}개 되돌림",
  ],
  "canvas.percent.steps": [{ one: "1 step", other: "{count} steps" }, "단계 {count}개"],
  "canvas.percent.checked": [
    { one: "1 step, {tests} tests pass", other: "{count} steps, {tests} tests pass" },
    "단계 {count}개, 테스트 {tests}개 통과",
  ],

  "canvas.zoom.out": ["Smaller", "작게"],
  "canvas.zoom.in": ["Larger", "크게"],
  "canvas.zoom.fit": ["Fit", "화면에 맞춤"],

  "canvas.follow.on": ["Following the {agent} chat", "{agent} 대화 연결됨"],
  "canvas.follow.ended": ["{agent} chat ended at {time}", "{agent} 대화가 {time}에 종료됨"],
  "canvas.follow.noNews": ["No updates since {time}", "{time} 이후 응답 없음"],
  "canvas.follow.none": ["No chat to follow", "연결된 대화가 없습니다"],
  "canvas.follow.app": ["Work started in LEMON", "LEMON에서 시작한 작업"],

  "canvas.message.which": ["Chats of this project", "이 프로젝트의 대화"],
  "canvas.message.which.now": ["Chat: {title}", "대화: {title}"],
  "canvas.message.works": ["Working", "진행 중"],
  "canvas.message.waits": ["Waiting for you", "내 답 대기"],
  "canvas.message.rests": ["Idle", "대기 중"],
  "canvas.message.ended": ["Ended", "종료됨"],
  "canvas.said.all": ["Show all", "전체 보기"],
  "canvas.said.less": ["Show less", "접기"],

  "canvas.empty.title": [
    "Call LEMON from a chat and the plan appears here",
    "대화에서 LEMON을 호출하면 계획이 여기에 표시됩니다",
  ],
  "canvas.empty.called": ["The plan appears here once it arrives", "계획이 오면 여기에 표시됩니다"],
  "canvas.empty.noAgents": ["No agents connected", "연결한 에이전트가 없습니다"],
  "canvas.empty.note": [
    "Connect an agent to call LEMON from a chat.",
    "에이전트를 연결하면 대화에서 LEMON을 호출할 수 있습니다.",
  ],
  "canvas.empty.connect": ["Connect in Settings", "설정에서 연결"],
  "canvas.empty.copy": ["Copy {command}", "{command} 복사"],
} as const satisfies Texts;
