// Pro's decisions, an earlier time and the plans that were replaced (section 12.9).
import type { Texts } from "../../shared/texts.ts";

export const decisions = {
  "decisions.title": ["Decisions", "결정"],
  "decisions.state": ["State", "상태"],
  "decisions.text": ["Decision", "내용"],
  "decisions.from": ["From", "출처"],
  "decisions.used": ["Used in", "쓰인 곳"],
  "decisions.when": ["When", "시각"],

  "decisions.state.open": ["Open", "미확인"],
  "decisions.state.settled": ["Settled", "확정"],
  "decisions.state.replaced": ["Replaced", "대체됨"],
  "decisions.state.retired": ["Retired", "폐기됨"],
  "decisions.from.person": ["You", "직접 적음"],
  "decisions.from.confirmed": ["Confirmed", "가정, 확인함"],
  "decisions.from.assumption": ["Assumption", "가정"],

  "decisions.none": [
    "Nothing was decided or assumed yet.",
    "아직 결정하거나 가정한 것이 없습니다.",
  ],
  "decisions.noneThen": [
    "Nothing was decided or assumed by then.",
    "그때까지 결정하거나 가정한 것이 없었습니다.",
  ],
  "decisions.gone": ["This decision is not recorded.", "이 결정의 기록이 없습니다."],
  "decisions.former": ["Replaced and retired", "대체되거나 폐기된 결정"],

  "decisions.may": ["Permissions", "권한"],
  "decisions.may.project": ["this project", "이 프로젝트"],
  "decisions.may.read": ["Read files", "파일 읽기"],
  "decisions.may.edit": ["Edit files", "파일 수정"],
  "decisions.may.commands": ["Any other command", "다른 명령"],
  "decisions.may.internet": ["Internet", "인터넷"],
  "decisions.may.allowed": ["Allowed", "허용"],
  "decisions.may.asks": ["Asks", "묻기"],
  "decisions.may.cursor": ["Set in Cursor", "Cursor에서 정함"],
  "decisions.may.rules": ["Rules…", "규칙…"],

  "decisions.time": ["at {time}", "{time}"],
  "decisions.day": ["on {day}, {time}", "{day} {time}"],
  "decisions.moment": ["{day}, {time}", "{day} {time}"],
  "decisions.assumedBy": ["{agent} assumed this {when}", "{agent}의 가정, {when}"],
  "decisions.assumed": ["Assumed {when}", "가정, {when}"],
  "decisions.confirmedBy": [
    "{agent} assumed this, you confirmed it {when}",
    "{agent}의 가정, {when}에 확인함",
  ],
  "decisions.confirmed": ["Assumed, you confirmed it {when}", "가정, {when}에 확인함"],
  "decisions.decided": ["You decided this {when}", "직접 적음, {when}"],
  "decisions.right": ["Right", "맞음"],
  "decisions.change": ["Change…", "바꾸기…"],
  "decisions.words": ["The decision in your words", "직접 적은 내용"],
  "decisions.save": ["Change", "바꾸기"],
  "decisions.why": ["Why it had to assume", "가정한 이유"],
  "decisions.reason": ["Reason", "이유"],
  "decisions.task": ["Task", "작업"],
  "decisions.before": ["In place of", "변경 전"],
  "decisions.after": ["Replaced by", "변경 후"],

  "decisions.since": ["Changed after {time}", "{time} 이후에 변경된 파일"],
  "decisions.since.files": ["Files changed since then", "그 뒤로 변경된 파일"],
  "decisions.since.none": ["No file changed after this.", "이 뒤로 변경된 파일이 없습니다."],
  "decisions.since.play": ["Play from here", "여기부터 재생"],
  "decisions.since.pause": ["Pause", "일시 중지"],
  "decisions.since.now": ["Back to now", "지금으로"],

  "decisions.plans": ["Earlier plans", "이전 계획"],
  "decisions.plans.open": ["Earlier plans…", "이전 계획…"],
  "decisions.plans.done": ["Finished", "완료"],
  "decisions.plans.replaced": ["Replaced", "대체됨"],
} as const satisfies Texts;
