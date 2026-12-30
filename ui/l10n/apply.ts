// The texts of applying to main on the canvas of Lite and in the timeline of Pro
// (docs/canvas-timeline.md section 14). The words are those of docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const apply = {
  "apply.page.back": ["Map", "맵으로"],
  "apply.page.title": ["Apply {title} to {branch}", "{title|을/를} {branch}에 적용"],
  "apply.page.title.project": ["Apply {title} to the project", "{title|을/를} 프로젝트에 적용"],

  // The features and their files.
  "apply.page.features": ["Changes by feature", "기능별 변경"],
  "apply.page.tick": ["Apply {name}", "{name} 적용하기"],
  "apply.page.files": [{ one: "{count} file", other: "{count} files" }, "파일 {count}개"],
  "apply.page.code": ["Changed code", "변경된 코드"],
  "apply.page.on": ["On {branch}", "{branch}에 있음"],
  "apply.page.on.project": ["In the project", "프로젝트에 있음"],

  // The line of main.
  "apply.page.line": ["Changes on {branch}", "{branch}에 들어간 변경"],
  "apply.page.line.project": ["Changes in the project", "프로젝트에 들어간 변경"],
  "apply.page.next": ["Next plan", "다음 계획"],
  "apply.page.at": ["Applied to {branch} at {time}", "{time}에 {branch}에 적용"],
  "apply.page.at.project": ["Applied to the project at {time}", "{time}에 프로젝트에 적용"],
  "apply.page.at.part": [
    "{count} applied to {branch} at {time}",
    "{time}에 {count}개만 {branch}에 적용",
  ],
  "apply.page.at.part.project": [
    "{count} applied to the project at {time}",
    "{time}에 {count}개만 프로젝트에 적용",
  ],

  // What was checked.
  "apply.page.tests": [
    { one: "{count} test passed", other: "{count} tests pass" },
    "테스트 {count}개 통과",
  ],
  "apply.page.tests.free": [
    { one: "{count} test passed, no overlaps", other: "{count} tests pass, no overlaps" },
    "테스트 {count}개 통과, 겹친 곳 없음",
  ],
  "apply.page.free": ["No overlapping changes", "겹치는 변경 없음"],
  "apply.page.since": ["{branch} unchanged since {time}", "{branch|은/는} {time} 뒤로 그대로"],
  "apply.page.since.project": ["Project unchanged since {time}", "프로젝트는 {time} 뒤로 그대로"],

  // The request.
  "apply.page.changes": [{ one: "{count} change", other: "{count} changes" }, "변경 {count}개"],
  "apply.page.apply": ["Apply", "적용"],
  "apply.page.only": ["Apply only {count} selected", "고른 {count}개만 적용"],
  "apply.page.picked": ["Apply {count} selected", "고른 {count}개 적용"],
  "apply.page.one": ["Choose one by one", "하나씩 고르기"],
  "apply.page.all": ["Select all", "모두 고르기"],
  "apply.page.notYet": ["Not yet", "아직"],
  "apply.page.left": [
    {
      one: "Left out: {files}. It waits as “Apply the rest”.",
      other: "Left out: {files}. They wait as “Apply the rest”.",
    },
    "제외한 파일: {files}. “나머지 적용” 요청으로 남습니다.",
  ],
  "apply.page.files.more": ["{files} and {count} more", "{files} 외 {count}개"],

  // What a partial approval left out (docs/inside.md section 5).
  "apply.rest.apply": ["Apply the rest", "나머지 적용"],
  "apply.rest.before": [
    { one: "{count} file was applied before", other: "{count} files were applied before" },
    "먼저 적용한 파일 {count}개",
  ],
  "apply.rest.waits": [
    {
      one: "{count} file is waiting as “Apply the rest”",
      other: "{count} files are waiting as “Apply the rest”",
    },
    "파일 {count}개가 “나머지 적용” 요청으로 남아 있습니다",
  ],
  "apply.rest.applied": [
    {
      one: "{count} file of the rest was applied at {time}",
      other: "{count} files of the rest were applied at {time}",
    },
    "나머지 파일 {count}개를 {time}에 적용했습니다",
  ],
  "apply.rest.discarded": [
    {
      one: "{count} file of the rest was discarded at {time}",
      other: "{count} files of the rest were discarded at {time}",
    },
    "나머지 파일 {count}개를 {time}에 버렸습니다",
  ],
  "apply.rest.see": ["See the rest", "나머지 보기"],
  "apply.rest.blocked": ["The rest cannot be applied now", "지금은 나머지를 적용할 수 없습니다"],
  "apply.rest.discard": ["Discard the rest", "나머지 버리기"],
  "apply.rest.discard.ask": [
    {
      one: "The {count} file that is left goes away. What was applied stays.",
      other: "The {count} files that are left go away. What was applied stays.",
    },
    "남은 파일 {count}개가 없어집니다. 적용한 변경은 그대로 남습니다.",
  ],
  "apply.rest.gone": ["Discarded the rest", "나머지를 버렸습니다"],
  "apply.rest.stays": ["What was applied stays.", "적용한 변경은 그대로 남습니다."],

  // Folders that stood where the result writes a file (docs/inside.md section 10).
  "apply.aside": ["Move the folders aside and apply", "폴더를 옆으로 옮기고 적용"],
  "apply.moved": [
    {
      one: "{count} folder stood in the way. It has a new name:",
      other: "{count} folders stood in the way. They have new names:",
    },
    "자리에 있던 폴더 {count}개의 이름을 변경했습니다:",
  ],
  "apply.moved.now": ["is now", "새 이름:"],

  // Why it cannot be applied now.
  "apply.page.none": ["Nothing is selected", "고른 변경이 없음"],
  "apply.page.reading": ["Reading what changes…", "변경할 내용을 읽는 중…"],
  "apply.page.past": [
    "You are viewing an earlier time. Go back to now to answer",
    "이전 시점을 보는 중입니다. 지금으로 돌아와 답하세요",
  ],
  "apply.page.away": ["No updates since {time}", "{time} 이후 응답이 없습니다"],
  "apply.page.away.why": [
    "You cannot answer here until it reconnects.",
    "다시 연결되기 전에는 여기서 답할 수 없습니다.",
  ],

  // After it.
  "apply.page.done": ["Applied to {branch}", "{branch}에 적용했습니다"],
  "apply.page.done.project": ["Applied to the project", "프로젝트에 적용했습니다"],
  "apply.page.done.part": ["Applied the selected changes", "고른 변경만 적용했습니다"],
  "apply.page.undo": [
    "To undo, pick it under Changes in Pro.",
    "되돌리려면 Pro의 변경에서 고르세요.",
  ],
  "apply.page.see": ["See changes", "변경 보기"],
  "apply.page.later.canvas": [
    "Postponed. Open it again from the last block",
    "적용을 미뤘습니다. 맨 아래 블록에서 다시 열 수 있습니다",
  ],
  "apply.page.later.timeline": [
    "Not applied. You can reopen this from Changes",
    "적용을 미뤘습니다. 변경에서 다시 열 수 있습니다",
  ],
} as const satisfies Texts;
