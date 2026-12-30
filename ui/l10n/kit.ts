// The texts of the parts that the canvas and the timeline share (docs/canvas-timeline.md).
// The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const kit = {
  "kit.state.todo": ["To do", "할 일"],
  "kit.state.undone": ["Undone, to do again", "되돌림, 다시 할 일"],
  "kit.state.doing": ["In progress", "진행 중"],
  "kit.state.waiting": ["Waiting", "답 대기"],
  "kit.state.done": ["Done", "완료"],
  "kit.state.stopped": ["Stopped", "중지됨"],
  "kit.state.dropped": ["Removed", "제외"],

  // A step that an undo set back, with the time of the undo, and in a place without room for all of it.
  "kit.undone.at": ["Undone {time}, to do again", "{time}에 되돌림, 다시 할 일"],
  "kit.undone.time": ["Undone {time}", "{time}에 되돌림"],
  "kit.undone.word": ["Undone", "되돌림"],

  "kit.agent.me": ["You", "나"],

  "kit.source.estimate": ["Estimate", "추정"],
  "kit.source.said": ["Agent said", "에이전트 메시지"],
  "kit.source.confirmed": ["Verified", "확인됨"],

  "kit.code.more": [{ one: "1 more line", other: "{count} more lines" }, "{count}줄 더"],

  "kit.time.passed": ["{count} min", "{count}분째"],
  "kit.time.minutes": ["{count} min", "{count}분"],
} as const satisfies Texts;
