// The texts of the views of a step and of why the end moved in the timeline of Pro
// (docs/canvas-timeline.md section 13). The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const timePages = {
  // The bar below both views: whom the window follows, or the moment that is looked at.
  "time.page.following": ["Following the {agent} chat", "{agent} 대화 연결됨"],
  "time.page.ended": ["{agent} chat ended at {time}", "{agent} 대화가 {time}에 종료됨"],
  "time.page.silent": ["No updates since {time}", "{time} 이후 응답 없음"],
  "time.page.nobody": ["No chat to follow", "연결된 대화가 없습니다"],
  "time.page.rewound": ["Rewound to {time}", "{time|으로/로} 되감음"],
  "time.page.now": ["Back to now", "지금으로"],
  "time.page.waits": ["Waiting for you", "내 답 대기"],

  "time.step.notBegun": ["This step has not started", "아직 시작하지 않은 단계입니다"],
  "time.step.done": ["{from} to {to}, {count} min", "{from}부터 {to}까지 {count}분"],
  "time.step.doingFor": ["Since {from}, {count} min", "{from}부터 {count}분째"],
  "time.step.stopped": ["From {from}, stopped at {time}", "{from}부터, {time}에 중지됨"],
  "time.step.stoppedAt": ["Stopped at {time}", "{time}에 중지됨"],
  "time.step.droppedAt": ["Removed {time}", "{time}에 제외"],
  "time.step.changed": ["Files changed", "변경된 파일"],
  "time.step.read": ["Files read", "읽은 파일"],
  "time.step.lines": ["Lines changed", "변경된 줄"],
  "time.step.checks": ["Tests", "테스트"],
  "time.step.said": ["From {agents}", "{agents}의 메시지"],
  "time.step.files": ["{count}", "{count}개"],
  "time.step.nothing": ["None", "없음"],
  "time.step.passed": [
    { one: "1 run, last passed", other: "{count} runs, last passed" },
    "{count}번, 마지막 통과",
  ],
  "time.step.failed": [
    { one: "1 run, last failed", other: "{count} runs, last failed" },
    "{count}번, 마지막 실패",
  ],
  "time.step.ran": ["{count}x", "{count}번"],
  "time.step.noChecks": ["No tests ran in this step", "이 단계에서는 테스트를 실행하지 않았습니다"],
  "time.step.check.failed": ["Test failed", "테스트 실패"],
  "time.step.check.running": ["Testing", "테스트 중"],

  "time.drift.why": [
    "Why the end time moved from {from} to {to}",
    "예상 종료가 {from}에서 {to|이/가} 된 이유",
  ],
  "time.drift.asPlanned": ["End time is as first planned", "예상 종료는 처음 계획 그대로"],
  "time.drift.unknown": ["End time unknown", "예상 종료를 알 수 없음"],
  "time.drift.notYet": ["The estimate has not changed yet", "아직 바뀐 추정이 없습니다"],
  "time.drift.axis": ["Estimated\nend time", "예상\n종료"],
  "time.drift.first": ["First plan", "처음 계획"],
  "time.drift.steps": [
    { one: "1 step, {time}", other: "{count} steps, {time}" },
    "단계 {count}개, {time}",
  ],
  "time.drift.by": ["{step}, {minutes}", "{step}, {minutes}"],
  "time.drift.cause.late": ["Started late", "늦게 시작"],
  "time.drift.cause.over": ["Ran longer", "예상보다 길어짐"],
  "time.drift.cause.plan": ["Plan changed", "계획 변경"],
  "time.drift.cause.waited": ["Waiting for you", "내 답 대기"],
  "time.drift.cause.stopped": ["Stopped", "중지됨"],
  "time.drift.cause.faster": ["Moved earlier", "앞당겨짐"],
  "time.drift.cause.undone": ["Undone", "되돌림"],
  "time.drift.requests": [
    { one: "1 request, {minutes}", other: "{count} requests, {minutes}" },
    "요청 {count}개, {minutes}",
  ],
  "time.drift.waited": ["Time spent waiting for you", "내 답 대기 시간"],
  "time.drift.more": ["Added work", "추가된 일"],
  "time.drift.unchanged": ["End time unchanged", "예상 종료는 그대로"],
  "time.drift.pushed": ["{count} min of it caused delay", "그중 {count}분 늦어짐"],
  "time.drift.estimate": [
    "Estimates combine the time the agent gave with the time taken so far.",
    "추정은 에이전트가 말한 예상 시간과 지금까지 실제로 걸린 시간을 함께 씁니다.",
  ],
} as const satisfies Texts;
