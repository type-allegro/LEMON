// The texts beside the canvas of Lite and those of its narrow window (docs/canvas-timeline.md section
// 12). The words are those of docs/design/canvas-timeline/copy.csv where the reference has them.
import type { Texts } from "../../shared/texts.ts";

export const canvasSide = {
  "side.waiting": ["Waiting for you", "답 대기 중인 일"],
  "side.trouble": ["Stopped work", "중지된 작업"],
  "side.changed": ["Changed plan", "변경된 계획"],
  "side.others": ["Other projects", "다른 프로젝트"],
  "side.from": ["Requests from {project}", "{project}에서 온 요청"],
  "side.before": ["Previous request", "이전 요청"],
  "side.next": ["Next request", "다음 요청"],
  "side.smaller": ["Collapse", "접기"],
  "side.fold": ["Collapse panel", "패널 접기"],

  "side.ended": ["Chat ended at {at, time}", "대화가 {at, time}에 종료됨"],
  "side.ended.goOn": [
    "The map is still here. LEMON can go on with the chat, and it picks up on this map.",
    "맵은 남아 있습니다. LEMON이 대화를 이어 가면 이 맵에 이어집니다.",
  ],
  "side.ended.call": [
    "The map is still here. To continue, call LEMON from a new chat in the same folder. It picks up on this map.",
    "맵은 남아 있습니다. 이어 하려면 같은 폴더의 새 대화에서 LEMON을 호출하세요. 이 맵에 이어집니다.",
  ],
  "side.ended.joins": [
    "The map is still here. A new chat in the same folder connects by itself and picks up on this map.",
    "맵은 남아 있습니다. 같은 폴더에서 새 대화를 시작하면 자동으로 연결되어 이 맵에 이어집니다.",
  ],
  "side.away": ["No updates since {at, time}", "{at, time} 이후 응답이 없습니다"],
  "side.away.text": [
    "The chat may still be running in the terminal.",
    "대화는 터미널에서 계속될 수 있습니다.",
  ],
  "side.away.retry": ["Retrying every 5 seconds.", "5초마다 다시 연결합니다."],
  "side.away.now": ["Reconnect now", "지금 다시 연결"],

  "side.change.by": ["Changed by {agent} at {at, time}", "{agent|이/가} {at, time}에 변경함"],
  "side.change.at": ["Changed at {at, time}", "{at, time}에 변경됨"],
  "side.change.of": ["Plan changed: {feature}", "{feature}의 계획이 변경됨"],
  "side.change.several": ["Plan changed", "계획이 변경됨"],
  "side.change.added": ["Added", "추가"],
  "side.change.split": ["Split", "분할"],
  "side.change.dropped": ["Removed", "제외"],
  "side.change.resized": ["Resized", "크기"],
  "side.change.moved": ["Moved", "이동"],
  "side.change.seen": ["Got it", "확인"],
  "side.percent": ["Overall progress, estimate", "전체 진행, 추정"],
  "side.percent.fell": ["Down from {before}% to {after}%", "{before}%에서 {after}%로 내려감"],
  "side.percent.rose": ["Up from {before}% to {after}%", "{before}%에서 {after}%로 올라감"],
  "side.percent.same": ["Still {after}%", "{after}% 그대로"],
  "side.percent.more": [
    "It went down because work was added. Finished steps are unchanged.",
    "할 일이 늘어 내려갔습니다. 완료된 단계는 그대로입니다.",
  ],
  "side.percent.less": [
    "It went up because work was removed. Finished steps are unchanged.",
    "할 일이 줄어 올라갔습니다. 완료된 단계는 그대로입니다.",
  ],
  "side.end.later": [
    "The end time moves later, from {before} to {after}.",
    "예상 종료는 {before}에서 {after|으로/로} 늦어집니다.",
  ],
  "side.end.earlier": [
    "The end time moves earlier, from {before} to {after}.",
    "예상 종료는 {before}에서 {after|으로/로} 앞당겨집니다.",
  ],
  "side.end.same": ["The end time stays at {after}.", "예상 종료는 {after} 그대로입니다."],

  "side.step.added": ["Added at {at, time}.", "{at, time}에 추가."],
  "side.step.dropped": ["Removed at {at, time}.", "{at, time}에 제외."],
  "side.step.number": ["Request {number}", "{number}번 요청"],
  "side.step.begins": ["Expected start", "예상 시작"],
  "side.step.ends": ["Ends around {at, time}", "{at, time}쯤 종료"],
  "side.step.unknown": ["Unknown", "알 수 없음"],
  "side.step.code": ["Code changes and result", "변경된 코드와 결과"],
  "side.step.pro": ["View in Pro", "Pro에서 보기"],

  "narrow.plan": ["Plan", "계획"],
  "narrow.done": ["Done", "완료"],
  "narrow.steps": [
    { one: "{done} of 1 step done", other: "{done} of {count} steps done" },
    "단계 {count}개 중 {done}개 완료",
  ],
  "narrow.asOf": ["As of {at, time}", "{at, time}에 받은 값"],
  "narrow.notStarted": ["Not started", "아직 시작하지 않음"],
  "narrow.fell": ["Down from {before}%", "{before}%에서 내려감"],
  "narrow.fold.done": [
    { one: "1 step done", other: "{count} steps done" },
    "완료된 단계 {count}개",
  ],
  "narrow.fold.todo": [{ one: "1 step left", other: "{count} steps left" }, "남은 단계 {count}개"],
  "narrow.fold.dropped": [
    { one: "1 step removed", other: "{count} steps removed" },
    "제외한 단계 {count}개",
  ],
  "narrow.waits": ["Waiting {count} min", "답 대기 {count}분"],
  "narrow.waits.now": ["Waiting, just now", "답 대기, 방금"],
  "narrow.works": ["{now}, {count} min", "{now}, {count}분"],
  "narrow.stopped": ["Stopped at {at, time}", "{at, time}에 중지됨"],
  "narrow.ended": ["Ended {at, time}", "{at, time}에 종료"],
  "narrow.sheet.fold": ["Minimize", "접기"],
} as const satisfies Texts;
