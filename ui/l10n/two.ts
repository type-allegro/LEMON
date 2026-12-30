// The texts of two answers side by side on the canvas of Lite and in the timeline of Pro
// (docs/canvas-timeline.md section 14). The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const two = {
  "two.view": ["Two answers side by side", "두 답 나란히 비교"],
  "two.map": ["Map", "맵으로"],
  "two.gone": ["This request is no longer open", "더는 열려 있지 않은 요청입니다"],

  // The versions and their examples.
  "two.use": ["Use {answer}", "{answer|으로/로} 하기"],
  "two.choose": ["Choose {answer}", "{answer|으로/로} 정하기"],
  "two.same": ["Both answers match", "두 답이 같음"],
  "two.gives": ["What {agent} gives", "{agent}의 답"],
  "two.fails": ["Fails: {text}", "오류: {text}"],
  "two.fails.only": ["Fails", "오류"],
  "two.checks": [
    { one: "{count} test passed", other: "{count} tests pass" },
    "테스트 {count}개 통과",
  ],
  "two.checks.some": ["{passed} of {total} tests pass", "테스트 {total}개 중 {passed}개 통과"],
  "two.code": ["Code of {agent}", "{agent}의 코드"],
  "two.code.all": ["Full code", "코드 전체"],
  "two.code.less": ["Collapse", "접기"],
  "two.code.none": ["No lines to show", "보여 줄 줄이 없음"],

  // What an answer brings, and what was answered.
  "two.then": ["What follows each choice", "고르면 이어지는 일"],
  "two.then.more": [{ one: "{count} more step", other: "{count} more steps" }, "단계 {count}개 더"],
  "two.chosen": ["You chose at {time}", "내가 {time}에 고름"],
  "two.chosen.other": ["Chosen at {time}", "{time}에 고름"],
  "two.chosen.plain": ["Chosen", "고른 답"],
  "two.wrote": ["You wrote at {time}", "내가 {time}에 적음"],
  "two.combined": ["You had them combined at {time}", "내가 {time}에 병합하라고 함"],
  "two.not": ["Not chosen", "고르지 않음"],
  "two.own": ["Neither? Write your own", "둘 다 아니면 직접 적기"],

  // The other files of the same work.
  "two.files": [
    {
      one: "{count} more file to answer",
      other: "{count} more files to answer",
    },
    "답 대기 파일이 {count}개 더 있음",
  ],

  // The timeline.
  "two.paused": ["paused {time}", "{time} 일시 중지"],
  "two.work": ["{name}, {from} to {to}", "{name}, {from}부터 {to}까지"],
  "two.work.none": ["Work, {from} to {to}", "작업, {from}부터 {to}까지"],
  "two.began.both": ["Both agents started at {time}", "두 에이전트가 {time}에 같이 시작함"],
  "two.began": ["{agent} started at {time}", "{agent|이/가} {time}에 시작함"],
  "two.agree.one": [
    "Both give {answer} for {input}.",
    "{input|은/는} 둘 다 {answer|으로/로} 답합니다.",
  ],
  "two.agree": [
    {
      one: "Both give the same answer for {count} other example.",
      other: "Both give the same answer for {count} other examples.",
    },
    "다른 예시 {count}개는 두 답이 같습니다.",
  ],
  "two.pass.both": [
    { one: "Both pass the {count} test.", other: "Both pass all {count} tests." },
    "테스트는 두 쪽 모두 {count}개 통과했습니다.",
  ],
  "two.pass": [
    "{agent} passes {passed} of {total} tests.",
    "{agent|은/는} 테스트 {total}개 중 {passed}개를 통과했습니다.",
  ],

  // Nothing can be answered.
  "two.away": ["No updates since {time}", "{time} 이후 응답이 없습니다"],
  "two.away.text": [
    "You cannot answer here until it reconnects.",
    "다시 연결되기 전에는 여기서 답할 수 없습니다.",
  ],
  "two.past": [
    "You are viewing an earlier time. Go back to now to answer",
    "이전 시점을 보는 중입니다. 지금으로 돌아와 답하세요",
  ],
} as const satisfies Texts;
