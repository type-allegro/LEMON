// What happened in a project, as the host tells it (`app.events`, sections 12.5 and 14.6), and work
// that was started in the app (12.10).
import type { Texts } from "../../shared/texts.ts";

export const work = {
  // An event is one line: a command, a path, the first line of a prompt.
  "event.line": ["{text}", "{text}"],
  "event.files": ["No files", "파일 없음"],
  "event.filesMore": ["{path} and {count} more", "{path} 외 {count}개"],
  "event.asked": ["Asked a question", "질문함"],
  "event.called": ["Called LEMON", "LEMON 호출"],
  "event.commit": ["{sha} {subject}", "{sha} {subject}"],
  "event.decision.made": ["{value}", "{value}"],
  "event.decision.confirmed": ["Confirmed: {value}", "확인: {value}"],
  "event.decision.replaced": ["Changed to: {value}", "변경: {value}"],
  "event.decision.retired": ["Retired: {value}", "폐기: {value}"],

  // The agent's own plan and to-do list, and the changes it reports.
  "event.plan.add": ["Added: {step}", "추가: {step}"],
  "event.plan.began": ["Started planning", "계획 세우기 시작"],
  "event.plan.done": ["Done: {step}", "완료: {step}"],
  "event.plan.drop": ["Dropped: {step}", "제외: {step}"],
  "event.plan.file": ["Wrote its plan", "계획 작성"],
  "event.plan.list": ["Updated the to-do list", "할 일 목록 변경"],
  "event.plan.move": ["Moved: {step}", "이동: {step}"],
  "event.plan.now": ["Working on: {step}", "작업 중: {step}"],
  "event.plan.proposed": ["Proposed a plan", "계획 제안"],
  "event.plan.rename": ["Renamed: {step}", "이름 변경: {step}"],
  "event.plan.reopen": ["Reopened: {step}", "다시 엶: {step}"],
  "event.plan.resize": ["Size changed: {step}", "크기 변경: {step}"],
  "event.plan.set": ["Plan: {title}", "계획: {title}"],
  "event.plan.split": ["Split: {step}", "분할: {step}"],
  "event.plan.start": ["Started: {step}", "시작: {step}"],
  "event.plan.task": ["Task done: {task}", "할 일 완료: {task}"],
  "event.plan.undo": ["Undone, to do again: {step}", "되돌림, 다시 할 일: {step}"],

  // The conversation itself.
  "event.session.again": ["Conversation reopened", "대화를 다시 엶"],
  "event.session.end": ["Conversation ended", "대화 종료"],
  "event.session.failed": ["The agent stopped: {reason}", "에이전트가 중지됨: {reason}"],
  "event.session.interrupted": ["Conversation interrupted", "대화 중단"],
  "event.session.paused": ["Paused", "일시 중지"],
  "event.session.resumed": ["Resumed", "다시 시작"],
  "event.session.start": ["Conversation started", "대화 시작"],

  // What LEMON does with the copies of a Run.
  "event.merge.applied": [
    {
      one: "Applied to the project: 1 file",
      other: "Applied to the project: {count} files",
    },
    "프로젝트에 적용: 파일 {count}개",
  ],
  "event.merge.conflict": [
    {
      one: "Merged the copies: the same lines changed in 1 file",
      other: "Merged the copies: the same lines changed in {count} files",
    },
    "워크트리 병합: 파일 {count}개에서 같은 줄이 변경됨",
  ],
  "event.merge.done": [
    { one: "Merged the copies: 1 file", other: "Merged the copies: {count} files" },
    "워크트리 병합: 파일 {count}개",
  ],
  "event.wait.conflict": ["Choose a version: {title}", "버전 선택: {title}"],

  // What the person took back.
  "event.undo.file": ["Undid {path}", "{path} 되돌림"],
  "event.undo.files": [
    { one: "Undid 1 file", other: "Undid {count} files" },
    "파일 {count}개 되돌림",
  ],

  // Why a conversation is not forgotten.
  "call.refused.projectWorks": [
    "Work that was started in LEMON is still running in this project. Stop it first.",
    "이 프로젝트에서 LEMON으로 시작한 작업이 아직 진행 중입니다. 먼저 중지하세요.",
  ],
  "call.refused.works": [
    "This conversation was started in LEMON and is still running. Stop it first.",
    "LEMON에서 시작한 대화가 아직 진행 중입니다. 먼저 중지하세요.",
  ],
} satisfies Texts;
