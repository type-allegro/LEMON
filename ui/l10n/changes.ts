// Pro's changes, apply and undo (sections 12.7, 12.8), and the view of changed lines.
import type { Texts } from "../../shared/texts.ts";

export const changes = {
  // The lines of a file.
  "code.open": [
    { one: "Show {count} unchanged line", other: "Show {count} unchanged lines" },
    "변경되지 않은 {count}줄 보기",
  ],
  "code.rest": [
    { one: "{count} unchanged line", other: "{count} unchanged lines" },
    "변경되지 않은 {count}줄",
  ],
  "code.more": [{ one: "{count} more line", other: "{count} more lines" }, "그 밖에 {count}줄"],
  "code.same": ["No line changed", "변경된 줄 없음"],
  "code.at": ["{path}, line {line}", "{path}, {line}번째 줄"],
  "code.chosen": [
    { one: "{count} line selected", other: "{count} lines selected" },
    "{count}줄 선택",
  ],

  // The sets of a day.
  "changes.today": ["Changes today", "오늘 변경된 것"],
  "changes.until": ["Changes until {time}", "{time}까지 변경된 것"],
  "changes.filter": ["Filter", "필터"],
  "changes.filter.name": ["Filter the changes", "변경 필터"],
  "changes.filter.by": ["Filter: {who}", "필터: {who}"],
  "changes.filter.all": ["Everything", "전체"],
  "changes.more": ["More", "더 보기"],
  "changes.more.name": ["More for the changes", "변경된 것 더 보기"],
  "changes.openAll": ["Open all in editor", "모두 편집기로 열기"],
  "changes.day.today": ["Today", "오늘"],
  "changes.files": [{ one: "{count} file", other: "{count} files" }, "파일 {count}개"],
  "changes.files.more": [
    { one: "{count} more file", other: "{count} more files" },
    "그 밖의 파일 {count}개",
  ],
  "changes.reverted": ["Undone", "되돌림"],
  "changes.reverted.at": ["Undone at {time}", "{time}에 되돌림"],
  "changes.none": ["No changes today", "오늘 변경된 것 없음"],
  "changes.none.until": ["No changes until then", "그때까지 변경된 것 없음"],
  "changes.none.by": ["No changes by {who}", "{who|이/가} 변경한 것 없음"],
  "changes.none.own": ["No edits of your own", "직접 고친 것 없음"],
  "changes.none.task": ["{task}: no changes", "{task}: 변경된 것 없음"],

  // The lines of a set.
  "changes.tools": ["Changed lines", "변경된 줄"],
  "changes.choose": ["Choose changes", "볼 변경 고르기"],
  "changes.look": ["Arrangement", "보기 방식"],
  "changes.unified": ["Unified", "인라인"],
  "changes.split": ["Side by side", "나란히"],
  "changes.previous": ["Previous change", "이전 변경"],
  "changes.next": ["Next change", "다음 변경"],
  "changes.editor": ["Open in editor", "편집기로 열기"],
  "changes.copy": ["Copy", "워크트리"],
  "changes.copy.gone": ["The copy is gone", "워크트리가 없어짐"],
  "changes.undo": ["Undo", "되돌리기"],
  "changes.undo.of": ["Undo {path}", "{path} 되돌리기"],
  "changes.what.added": ["New file", "새 파일"],
  "changes.what.deleted": ["Deleted", "삭제됨"],
  "changes.what.renamed": ["Renamed", "이름 변경됨"],
  "changes.what.link": ["Link", "링크"],
  "changes.what.submodule": ["Submodule", "서브모듈"],
  "changes.what.program": ["Can be run now", "실행할 수 있게 됨"],
  "changes.what.noProgram": ["Can no longer be run", "실행할 수 없게 됨"],
  "changes.what.noLink": ["No longer a link", "더는 링크가 아님"],
  "changes.what.empty": ["Empty", "비어 있음"],
  "changes.what.noText": [
    "Binary or larger than 2 MB, so there are no lines to show",
    "바이너리이거나 2MB보다 커서 보여 줄 줄이 없음",
  ],
  "changes.what.noBefore": [
    "The content before this change was not recorded",
    "변경 전 내용이 기록되지 않음",
  ],
  "changes.what.pending": ["The copies are not merged yet", "워크트리를 아직 병합하지 않음"],

  // The history of a file.
  "changes.history.back": ["Back to the changes of the day", "그날 변경된 것으로 돌아가기"],
  "changes.history.none": ["No recorded change of this file", "이 파일의 변경 기록 없음"],

  // What a set is about.
  "changes.set.note": ["{who}, {time}", "{who}, {time}"],
  "changes.set.copy": ["{who}, in the copy", "{who}의 워크트리"],
  "changes.undoAll": ["Undo all…", "모두 되돌리기…"],
  "changes.set.instruction": ["Your instruction", "내 프롬프트"],
  "changes.set.reaches": ["Reaches", "영향"],
  "changes.set.reaches.more": ["{count} more", "그 밖에 {count}개"],
  "changes.set.checks": ["Checks", "검사"],
  "changes.set.checks.passed": ["{passed} of {total} passed", "{total}개 중 {passed}개 통과"],
  "changes.set.checks.only": [
    "{passed} of {total} passed, but the check failed",
    "{total}개 중 {passed}개 통과, 검사는 실패",
  ],
  "changes.set.checks.good": ["Passed", "통과"],
  "changes.set.checks.bad": ["Failed", "실패"],
  "changes.set.checks.none": ["None since this change", "이 변경 뒤로 실행 안 함"],
  "changes.set.checks.untold": ["Result unknown", "결과 알 수 없음"],
  "changes.set.assumed": ["Assumed", "가정"],
  "changes.set.open": ["open", "미확인"],

  // Undo.
  "undo.title": ["Undo preview", "되돌리기 미리 보기"],
  "undo.files": ["Files", "파일"],
  "undo.named": ["{paths} and {count} more", "{paths} 외 {count}개"],
  "undo.deletes": ["Is deleted", "삭제됨"],
  "undo.recreates": ["Is made again", "다시 만들어짐"],
  "undo.cut": ["Too large to show here", "여기에 보여 주기에는 너무 큼"],
  "undo.free": ["No later change touches these lines", "나중에 변경된 줄과 겹치지 않음"],
  "undo.same": ["Files are still as they were", "파일은 아직 그대로"],
  "undo.pause": [
    {
      one: "An agent still works on these files. It is paused first.",
      other: "{count} agents still work on these files. They are paused first.",
    },
    "아직 이 파일로 작업 중인 에이전트 {count}개를 먼저 일시 중지함",
  ],
  "undo.staged": ["Stays staged in git: {paths}", "git에 스테이징된 채로 남음: {paths}"],
  "undo.new": [
    "The files changed. This is a new preview.",
    "파일이 변경되어 미리 보기를 새로 만들었습니다.",
  ],
  "undo.ways": ["Other ways", "다른 방법"],
  "undo.cancel": ["Cancel", "취소"],
  "undo.do": [{ one: "Undo {count} file", other: "Undo {count} files" }, "파일 {count}개 되돌리기"],
  "undo.done": [
    { one: "{count} file undone", other: "{count} files undone" },
    "파일 {count}개를 되돌림",
  ],
  "undo.left": ["Left as they were: {paths}", "그대로 둔 파일: {paths}"],

  // Apply.
  "apply.title": ["Apply to {branch}", "{branch}에 적용"],
  "apply.title.project": ["Apply to the project", "프로젝트에 적용"],
  "apply.from": ["{who}, in the copy", "{who}의 워크트리"],
  "apply.to": ["your folder", "내 폴더"],
  "apply.files": ["Files", "파일"],
  "apply.checks.passed": [
    {
      one: "{count} check passed on the merged result",
      other: "{count} checks passed on the merged result",
    },
    "병합 결과에서 검사 {count}개 통과",
  ],
  "apply.checks.none": [
    "Nothing was checked: no command for checks was found",
    "검사 명령을 찾지 못해 검사하지 않음",
  ],
  "apply.same": [
    "{branch} has not changed since the copy was made",
    "워크트리를 만든 뒤로 {branch|이/가} 그대로임",
  ],
  "apply.same.project": [
    "The project has not changed since the copy was made",
    "워크트리를 만든 뒤로 프로젝트가 그대로임",
  ],
  "apply.free": ["No other task touches these files", "다른 작업과 겹치는 파일 없음"],
  "apply.after": ["Can be undone afterwards", "적용한 뒤에도 되돌릴 수 있음"],
  "apply.gone": ["This no longer waits to be applied", "더는 적용을 기다리지 않음"],
  "apply.work": ["Show the work", "작업 보기"],
  "apply.done": [
    { one: "{count} file applied", other: "{count} files applied" },
    "파일 {count}개를 적용함",
  ],
} as const satisfies Texts;
