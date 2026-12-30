// The map of the code in Pro (docs/desktop.md section 12.3).
import type { Texts } from "../../shared/texts.ts";

export const map = {
  "map.name": ["Map of the code", "코드 맵"],
  "map.tools": ["Map tools", "맵 도구"],
  "map.levels": ["Level", "레벨"],
  "map.level.names": ["Names", "이름"],
  "map.level.files": ["Files", "파일"],
  "map.level.code": ["Code", "코드"],
  "map.layer.activity": ["Activity", "활동"],
  "map.layer.changes": ["Changes", "변경"],
  "map.layer.reach": ["Reach", "영향"],
  "map.layer.checks": ["Checks", "검사"],
  "map.zoom": ["Zoom", "배율"],
  "map.zoom.in": ["Zoom in", "확대"],
  "map.zoom.out": ["Zoom out", "축소"],
  "map.zoom.own": ["{percent}%, go to 100%", "{percent}%, 100%로 보기"],
  "map.fit": ["Show everything", "전체 보기"],

  // What an agent does at a file, and what it had done at an earlier time.
  "map.does.wait": ["Waiting", "답 대기"],
  "map.does.apply": ["Apply?", "적용 대기"],
  "map.does.edit": ["Editing", "수정"],
  "map.does.read": ["Reading", "읽기"],
  "map.does.plan": ["Planning", "계획"],
  "map.does.check": ["Checks", "검사"],
  "map.does.run": ["Running", "실행"],
  "map.does.bench": ["Benchmark", "벤치마크"],
  "map.does.merge": ["Merging", "병합"],
  "map.does.copies": ["A copy each", "각자 워크트리"],
  "map.did.edit": ["Edited", "수정함"],
  "map.did.read": ["Read", "읽음"],
  "map.did.plan": ["Planned", "계획함"],
  "map.did.check": ["Checked", "검사함"],
  "map.did.run": ["Ran", "실행함"],
  "map.did.bench": ["Benchmark", "벤치마크"],
  "map.did.merge": ["Merged", "병합함"],

  "map.next": ["if allowed", "허용하면 변경됨"],
  "map.indirect": ["indirect", "간접"],
  "map.later": ["from {time}", "{time} 생김"],
  "map.rest": [{ one: "{count} more file", other: "{count} more files" }, "파일 {count}개 더"],
  "map.rest.changed": ["{count} changed", "{count}개 변경됨"],
  "map.more": ["{count} more at work", "{count}곳 더 작업 중"],
  "map.files": [{ one: "{count} file", other: "{count} files" }, "파일 {count}개"],
  "map.tests.none": ["No result yet", "아직 결과 없음"],

  // The sheets of code.
  "map.gap": [{ one: "{count} line", other: "{count} lines" }, "{count}줄"],
  "map.lines.above": [
    { one: "{count} changed line above", other: "{count} changed lines above" },
    "위에 변경된 줄 {count}개",
  ],
  "map.lines.rest": [
    { one: "{count} more changed line", other: "{count} more changed lines" },
    "변경된 줄 {count}개 더",
  ],
  "map.code.none": ["No changed files", "변경된 파일이 없습니다"],
  "map.code.failed": ["The lines could not be read", "변경된 줄을 읽지 못했습니다"],

  // The states of a project.
  "map.empty": ["No files yet", "아직 파일이 없습니다"],
  "map.empty.note": [
    "They appear here as the agent writes them.",
    "에이전트가 만들면 여기에 나타납니다.",
  ],
  "map.reading": ["Reading {done} of {total} files", "파일 {total}개 중 {done}개 읽음"],
  "map.reading.start": ["Reading the project", "프로젝트를 읽는 중"],

  // What a screen reader says of a folder and a file, one after the other.
  "map.say.folder": [
    { one: "{name}, {count} file", other: "{name}, {count} files" },
    "{name}, 파일 {count}개",
  ],
  "map.say.open": ["{name}, show all files", "{name}, 모든 파일 보기"],
  "map.say.openCode": ["{name}, show all lines", "{name}, 모든 줄 보기"],
  "map.say.close": ["{name}, close", "{name}, 접기"],
  "map.say.tests": [
    "{passed} of {total} tests passed at {time}",
    "{time} 테스트 {total}개 중 {passed}개 통과",
  ],
  "map.say.testsOnly": [
    "{passed} of {total} tests passed at {time}, but the check failed",
    "{time} 테스트 {total}개 중 {passed}개 통과, 검사는 실패",
  ],
  "map.say.added": ["added", "추가됨"],
  "map.say.modified": ["changed", "변경됨"],
  "map.say.deleted": ["deleted", "삭제됨"],
  "map.say.renamed": ["renamed", "이름 변경됨"],
  "map.say.work": ["{agents}: {does} since {time}", "{agents}: {time}부터 {does}"],
  "map.say.worked": ["{agents}: {does} at {time}", "{agents}: {time} {does}"],
  "map.say.passed": ["checks passed at {time}", "{time} 검사 통과"],
  "map.say.failed": ["checks failed at {time}", "{time} 검사 실패"],
  "map.say.stale": ["changed after the checks at {time}", "{time} 검사 뒤에 변경됨"],
  "map.say.uses": ["uses {names}", "{names} 사용"],
  "map.say.usedBy": ["used by {names}", "{names}에서 사용"],
  "map.say.usedByMore": [
    {
      one: "used by {names} and {count} more file",
      other: "used by {names} and {count} more files",
    },
    "{names} 외 파일 {count}개에서 사용",
  ],
} as const satisfies Texts;
