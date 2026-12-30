// Requests: what the host says of them and what their cards say (chapter 7).
import type { Texts } from "../../shared/texts.ts";

export const asks = {
  // What is asked.
  "ask.title.apply": ["Apply: {title}", "적용: {title}"],
  "ask.title.applyRest": ["Apply the rest: {title}", "나머지 적용: {title}"],
  "ask.title.changes": ["Edit files?", "파일을 수정할까요?"],
  "ask.title.command": ["Run a command?", "명령을 실행할까요?"],
  "ask.title.connect": ["Connect to {host}?", "{host}에 연결할까요?"],
  "ask.title.create": ["Create {name}?", "{name|을/를} 만들까요?"],
  "ask.title.edit": ["Edit {name}?", "{name|을/를} 수정할까요?"],
  "ask.title.files": [
    { one: "Edit {count} file?", other: "Edit {count} files?" },
    "파일 {count}개를 수정할까요?",
  ],
  "ask.title.install": ["Install {name}?", "{name|을/를} 설치할까요?"],
  "ask.title.installAll": ["Install the packages?", "패키지를 설치할까요?"],
  "ask.title.installCount": [
    { one: "Install {count} package?", other: "Install {count} packages?" },
    "패키지 {count}개를 설치할까요?",
  ],
  "ask.title.installTwo": ["Install {name} and {other}?", "{name|과/와} {other|을/를} 설치할까요?"],
  "ask.title.network": ["Allow network access?", "네트워크 연결을 허용할까요?"],
  "ask.title.permissions": ["Allow extra permissions?", "추가 권한을 허용할까요?"],
  "ask.title.plan": ["Plan: {title}", "계획: {title}"],
  "ask.title.planOnly": ["A plan", "계획"],
  "ask.title.question": ["{question}", "{question}"],
  "ask.title.questions": ["{question} and {count} more", "{question} 외 {count}개"],
  "ask.title.remove": ["Remove {name}?", "{name|을/를} 제거할까요?"],
  "ask.title.removeCount": [
    { one: "Remove {count} package?", other: "Remove {count} packages?" },
    "패키지 {count}개를 제거할까요?",
  ],
  "ask.title.run": ["Run {command}?", "{command|을/를} 실행할까요?"],
  "ask.title.runMore": [
    "Run {programs} and {count} more?",
    "{programs} 외 {count}개를 실행할까요?",
  ],
  "ask.title.search": ["Search the web?", "웹에서 검색할까요?"],
  "ask.title.update": ["Update {name}?", "{name|을/를} 업데이트할까요?"],
  "ask.title.updateAll": ["Update the packages?", "패키지를 업데이트할까요?"],
  "ask.title.updateCount": [
    { one: "Update {count} package?", other: "Update {count} packages?" },
    "패키지 {count}개를 업데이트할까요?",
  ],
  "ask.title.use": ["Use {tool}?", "{tool|을/를} 쓸까요?"],
  "ask.title.useOf": ["Use {tool} of {server}?", "{server}의 {tool|을/를} 쓸까요?"],

  // How it ended.
  "ask.ended.allowed": ["Allowed", "허용함"],
  "ask.ended.allowedThere": ["Allowed in {agent}", "{agent}에서 허용함"],
  "ask.ended.answered": ["Answered", "답함"],
  "ask.ended.answeredThere": ["Answered in {agent}", "{agent}에서 답함"],
  "ask.ended.applied": ["Applied", "적용함"],
  "ask.ended.denied": ["Denied", "거부함"],
  "ask.ended.deniedThere": ["Denied in {agent}", "{agent}에서 거부함"],
  "ask.ended.discarded": ["Not applied", "적용하지 않음"],
  "ask.ended.noWindow": ["The window was closed", "창이 닫힘"],
  "ask.ended.planChanged": ["The plan changed", "계획이 변경됨"],
  "ask.ended.rechecked": ["Checking again", "다시 확인하는 중"],
  "ask.ended.rule": ["Allowed by a rule", "규칙에 따라 허용됨"],
  "ask.ended.sentBack": ["Changes asked for", "수정을 요청함"],
  "ask.ended.session": ["The conversation ended", "대화가 종료됨"],
  "ask.ended.started": ["Started", "시작함"],
  "ask.ended.stopped": ["Stopped", "중지됨"],
  "ask.ended.turn": ["The agent finished first", "에이전트가 먼저 마침"],
  "ask.event.ended": ["{how}: {title}", "{how}: {title}"],

  // Why an answer does not count.
  "ask.refused.allowedThere": [
    "This request was already allowed in {agent}.",
    "{agent}에서 이미 허용한 요청입니다.",
  ],
  "ask.refused.answeredThere": [
    "This question was already answered in {agent}.",
    "{agent}에서 이미 답한 질문입니다.",
  ],
  "ask.refused.codexWords": [
    "Codex takes only allow or deny for this request.",
    "Codex의 이 요청에는 허용이나 거부로만 답할 수 있습니다.",
  ],
  "ask.refused.cursorAllow": [
    "Cursor asks for permission itself. LEMON can only deny this command.",
    "허용은 Cursor에서 합니다. LEMON에서는 이 명령을 거부만 할 수 있습니다.",
  ],
  "ask.refused.deniedThere": [
    "This request was already denied in {agent}.",
    "{agent}에서 이미 거부한 요청입니다.",
  ],
  "ask.refused.there": [
    "This request is in {agent} now. Answer it there.",
    "지금은 {agent}에서 묻고 있습니다. {agent}에서 답하세요.",
  ],
  "ask.refused.planChanged": [
    "The plan changed before you answered. Nothing was started.",
    "답하기 전에 계획이 변경되었습니다. 시작한 것은 없습니다.",
  ],
  "ask.refused.planWords": [
    "Write what should change in the plan.",
    "계획에서 무엇을 바꿀지 적으세요.",
  ],
  "ask.refused.stopped": [
    "The agent was stopped before you answered. Nothing was allowed or denied.",
    "답하기 전에 에이전트가 중지되었습니다. 허용도 거부도 되지 않았습니다.",
  ],
  "ask.refused.unanswered": ["Answer every question first.", "모든 질문에 답하세요."],

  // What `Always` covers.
  "ask.offer.command": ["{words} …", "{words} …"],
  "ask.offer.other": ["{what}", "{what}"],
  "ask.offer.tool": ["{tool} of {server}", "{server}의 {tool}"],
  "ask.rule.risk": ["{match}, but not with this risk", "{match}, 이 위험은 제외"],

  // Connects to, changes, undo.
  "ask.connects.more": ["{host} and {count} more", "{host} 외 {count}곳"],
  "ask.connects.one": ["{host}", "{host}"],
  "ask.changes.both": ["{first}; {second}", "{first}; {second}"],
  "ask.changes.more": ["{path} and {count} more", "{path} 외 {count}개"],
  "ask.changes.nothing": ["Nothing", "없음"],
  "ask.changes.one": ["{path}", "{path}"],
  "ask.changes.outside": ["{path}, outside the project", "{path}, 프로젝트 밖"],
  "ask.changes.two": ["{path} and {other}", "{path}, {other}"],
  "ask.undo.package": ["Files yes, the package stays", "파일은 가능, 패키지는 남음"],
  "ask.undo.push": ["No, it changes the remote repository", "불가, 원격 저장소가 바뀜"],
  "ask.undo.yes": ["Yes", "가능"],

  // A result that waits to be applied.
  "ask.blocked.changed": [
    "The project folder changed after the copy was made. Check again.",
    "워크트리를 만든 뒤 프로젝트 폴더가 바뀌었습니다. 다시 확인하세요.",
  ],
  "ask.checks.failed": ["{command} failed", "{command} 실패"],
  "ask.checks.passed": ["{command} passed", "{command} 통과"],
  "ask.checks.tests": [
    { one: "{count} test passed", other: "{count} tests passed" },
    "테스트 {count}개 통과",
  ],

  // The card: what it asks and who asks.
  "ask.others": ["Other requests", "다른 요청"],
  "ask.who": ["{agent}, {subagent}", "{agent}, {subagent}"],
  "ask.subagent": ["sub-agent", "서브에이전트"],
  "ask.project": ["Project", "프로젝트"],
  "ask.elsewhere": ["Another project", "다른 프로젝트"],
  "ask.plan": ["Plan", "계획"],
  "ask.plan.start": ["Start with this plan?", "이 계획대로 시작할까요?"],
  "ask.plan.none": [
    "{agent} sent no plan with this. Look for it in the conversation.",
    "{agent|이/가} 계획을 함께 보내지 않았습니다. 대화에서 확인하세요.",
  ],
  "ask.plan.last": ["Last message of {agent}", "{agent}의 마지막 메시지"],
  "ask.apply.to": ["Apply to {branch}?", "{branch}에 적용할까요?"],
  "ask.apply.project": ["Apply to the project?", "프로젝트에 적용할까요?"],
  "ask.waits.there": ["Waiting in {agent}", "{agent}에서 답 대기 중"],

  // Its rows.
  "ask.row.reason": ["Reason", "이유"],
  "ask.row.connects": ["Connects to", "연결"],
  "ask.row.changes": ["Changes", "변경"],
  "ask.row.undo": ["Undo", "되돌리기"],
  "ask.row.risk": ["Risk", "위험"],
  "ask.row.rule": ["Rule", "규칙"],
  "ask.row.size": ["Size", "크기"],
  "ask.row.agents": ["Agents", "에이전트"],
  "ask.row.kept": ["Kept", "지킬 결정"],
  "ask.row.then": ["Then", "고르면"],
  "ask.quote": ["“{words}”", "“{words}”"],
  "ask.rule.none": ["None matches", "해당 없음"],
  "ask.cursor.note": ["Cursor asks for permission itself.", "허용은 Cursor가 직접 묻습니다."],
  "ask.size.features": [{ one: "{count} feature", other: "{count} features" }, "기능 {count}개"],
  "ask.size.steps": [{ one: "{count} step", other: "{count} steps" }, "단계 {count}개"],
  "ask.size.both": ["{features}, {steps}", "{features}, {steps}"],
  "ask.also.one": ["and {path}", "{path}도 변경됨"],
  "ask.also.more": ["and {path} and {count} more", "{path} 외 {count}개도 변경됨"],
  "ask.lines.more": [
    { one: "Show {count} more line", other: "Show {count} more lines" },
    "나머지 {count}줄 보기",
  ],

  // Several versions of a file.
  "ask.then.count": [
    {
      one: "Merges, then runs {count} check again",
      other: "Merges, then runs {count} checks again",
    },
    "병합하고 검사 {count}개를 다시 실행",
  ],
  "ask.then.checks": ["Merges, then runs the checks again", "병합하고 검사를 다시 실행"],
  "ask.then.only": ["Merges them", "병합"],
  "ask.combine": ["Have them combined", "둘을 병합하라고 하기"],

  // A result before it is applied.
  "ask.apply.same": ["{branch} has not changed since", "그사이 {branch|이/가} 바뀌지 않음"],
  "ask.apply.sameProject": ["The project has not changed since", "그사이 프로젝트가 바뀌지 않음"],
  "ask.apply.own.one": ["{path} has other changes", "{path}에 다른 변경이 있음"],
  "ask.apply.own.more": [
    "{path} and {count} more have other changes",
    "{path} 외 {count}개에 다른 변경이 있음",
  ],
  "ask.apply.free": ["No file shared with another task", "다른 작업과 겹치는 파일 없음"],
  "ask.apply.shared.one": ["Another task changed {path} too", "다른 작업도 {path|을/를} 변경함"],
  "ask.apply.shared.more": [
    "Another task changed {path} and {count} more too",
    "다른 작업도 {path} 외 {count}개를 변경함",
  ],
  "ask.check.good": ["Passed", "통과"],
  "ask.check.bad": ["Problem", "문제"],
  "ask.check.note": ["Note", "참고"],

  // The answers.
  "ask.answer": ["Answer", "답"],
  "ask.allow": ["Allow once", "이번만 허용"],
  // With the permission mode Claude Code suggests.
  "ask.allow.edits": ["Allow, and do not ask for edits", "허용하고 편집은 묻지 않기"],
  "ask.allow.mode": ["Allow, and switch to {mode}", "허용하고 권한 모드를 {mode|으로/로} 바꾸기"],
  "ask.always": ["Always", "항상"],
  "ask.always.in": ["Always allow in {project}", "{project}에서 항상 허용"],
  "ask.deny": ["Deny", "거부"],
  "ask.deny.hint": ["What should it do instead?", "대신 어떻게 할까요?"],
  "ask.back": ["Back", "이전"],
  "ask.there": ["Answer in {agent}", "{agent}에서 답하기"],
  "ask.cursor": ["Go on in Cursor", "Cursor에서 계속"],
  "ask.start": ["Start", "시작"],
  "ask.start.edits": ["Start, and do not ask for edits", "시작하고 편집은 묻지 않기"],
  "ask.start.mode": ["Start, and switch to {mode}", "시작하고 권한 모드를 {mode|으로/로} 바꾸기"],
  "ask.change": ["Ask for changes", "수정 요청"],
  "ask.change.hint": ["What should change?", "무엇을 바꿀까요?"],
  "ask.apply": [{ one: "Apply {count} file", other: "Apply {count} files" }, "파일 {count}개 적용"],
  "ask.apply.look": ["Check and apply", "확인하고 적용"],
  "ask.apply.again": ["Check again", "다시 확인"],
  "ask.later": ["Later", "나중에"],
  "ask.choose": ["Choose", "선택"],
  "ask.choose.one": ["Choose {label}", "{label} 선택"],
  "ask.words": ["Answer in your own words", "답을 직접 쓰기"],
  "ask.words.or": ["Or answer in your own words", "다른 답을 직접 쓰기"],
  "ask.place": ["{place} of {count}", "{count}개 중 {place}"],
  "ask.next": ["Next", "다음"],
  "ask.send": [{ one: "Send answer", other: "Send answers" }, "답 보내기"],
} as const satisfies Texts;
