// The texts of the paired computers (docs/inside.md section 9.2, docs/desktop.md section 14.13).
import type { Texts } from "../../shared/texts.ts";

export const computers = {
  // ---- the list ----
  "computers.list": ["Paired computers", "페어링한 컴퓨터"],
  "computers.none": [
    "Two computers are paired when one shows an address and a code and you enter them on the other.",
    "한 컴퓨터에 표시된 주소와 코드를 다른 컴퓨터에 입력하면 두 컴퓨터가 페어링됩니다.",
  ],
  "computers.refused.two": [
    "This names things of two computers, so it was not sent.",
    "두 컴퓨터의 항목을 함께 가리키는 요청이라 보내지 않았습니다.",
  ],
  "computers.state.connected": ["Connected", "연결됨"],
  "computers.state.away": ["Away", "연결 안 됨"],
  "computers.state.refused": ["Refused", "거부됨"],
  "computers.seen": ["Last seen {at}", "마지막 연결 {at}"],
  "computers.unseen": ["Not seen yet", "연결 기록 없음"],
  "computers.again": ["Pair again", "다시 페어링"],
  "computers.again.of": ["Pair {computer} again", "{computer} 다시 페어링"],
  "computers.again.note": [
    "The new pairing takes the place of the old one.",
    "새 페어링이 이전 페어링을 대체합니다.",
  ],
  "computers.again.off": ["Another pairing is open below.", "아래에 진행 중인 페어링이 있습니다."],
  "computers.remove": ["Remove", "제거"],
  "computers.remove.of": ["Remove {computer}", "{computer} 제거"],
  "computers.remove.ask": ["Remove {computer}?", "{computer|을/를} 제거할까요?"],
  "computers.remove.note": [
    "The other computer keeps this one until you remove it there too.",
    "상대 컴퓨터에서도 제거할 때까지 그 컴퓨터의 목록에는 이 컴퓨터가 남습니다.",
  ],
  "computers.remove.going": ["Removing…", "제거하는 중…"],
  "computers.removed": ["{computer} is removed.", "{computer|을/를} 제거했습니다."],

  // ---- the two ways to pair ----
  "computers.ways": ["Pair a computer", "컴퓨터 페어링"],
  "computers.add": ["Add a computer", "컴퓨터 추가"],
  "computers.enter": ["Enter a code", "코드 입력"],
  "computers.cancel": ["Cancel", "취소"],
  "computers.address": ["Address", "주소"],
  "computers.code": ["Code", "코드"],
  "computers.add.how": [
    "On the other computer, open the settings, go to “Computers” and press “Enter a code”.",
    "다른 컴퓨터에서 설정의 “컴퓨터”를 열고 “코드 입력”을 누르세요.",
  ],
  "computers.or": ["or", "또는"],
  "computers.left": ["{time} left", "{time} 남음"],
  "computers.ended": ["The code is no longer valid.", "코드가 더 이상 유효하지 않습니다."],
  "computers.enter.how": [
    "“Add a computer” on the other computer shows both.",
    "다른 컴퓨터에서 “컴퓨터 추가”를 누르면 주소와 코드가 표시됩니다.",
  ],
  "computers.enter.letters": [
    "A code has eight letters and digits.",
    "코드는 영문자와 숫자 8자입니다.",
  ],
  "computers.pair": ["Pair", "페어링"],
  "computers.pairing": ["Pairing…", "페어링하는 중…"],
  "computers.paired": ["{computer} is paired.", "{computer|과/와} 페어링했습니다."],

  // ---- the projects both computers have ----
  "computers.projects": ["Projects", "프로젝트"],
  "computers.projects.none": [
    "The same repository on two computers is one project. No project of this computer has a repository.",
    "두 컴퓨터에 같은 저장소가 있으면 하나의 프로젝트입니다. 이 컴퓨터의 프로젝트에는 저장소가 없습니다.",
  ],
  "computers.project.also": ["Also on {computer}", "{computer}에도 있음"],
  "computers.project.plan.here": ["The plan is on this computer.", "계획은 이 컴퓨터에 있습니다."],
  "computers.project.plan.there": ["The plan is on {computer}.", "계획은 {computer}에 있습니다."],
  "computers.project.plan.both": [
    "Both computers have a plan.",
    "두 컴퓨터에 모두 계획이 있습니다.",
  ],
  "computers.project.missing": [
    "{computer} has not opened this repository.",
    "{computer}에서는 이 저장소를 연 적이 없습니다.",
  ],
  "computers.project.missing.why": [
    "Its conversations show here once the folder was opened in LEMON there or LEMON was called from a conversation in it.",
    "그 컴퓨터의 LEMON에서 폴더를 열거나 그 폴더의 대화에서 LEMON을 호출하면 그 대화가 여기에 표시됩니다.",
  ],
  "computers.project.unread": [
    "Nothing was read from {computer} yet.",
    "{computer}에서 아직 읽은 내용이 없습니다.",
  ],
  "computers.project.asOf": ["As of {at}", "{at} 기준"],
  "computers.project.keep.here": ["Keep the plan of this computer", "이 컴퓨터의 계획 유지"],
  "computers.project.keep.there": ["Keep the plan of {computer}", "{computer}의 계획 유지"],
  "computers.project.ask.here": [
    "Keep the plan of this computer?",
    "이 컴퓨터의 계획을 유지할까요?",
  ],
  "computers.project.ask.there": [
    "Keep the plan of {computer}?",
    "{computer}의 계획을 유지할까요?",
  ],
  "computers.project.what.here": [
    "“{plan}” becomes the plan of both computers. “{other}” is kept as replaced, and the conversations of {computer} report to this computer from then on.",
    "“{plan}” 계획을 두 컴퓨터가 함께 씁니다. “{other}” 계획은 대체된 계획으로 보관되고, 이후 {computer}의 대화는 이 컴퓨터에 보고합니다.",
  ],
  "computers.project.what.there": [
    "“{plan}” becomes the plan of both computers. “{other}” is kept as replaced, and the conversations of this computer report to {computer} from then on.",
    "“{plan}” 계획을 두 컴퓨터가 함께 씁니다. “{other}” 계획은 대체된 계획으로 보관되고, 이후 이 컴퓨터의 대화는 {computer}에 보고합니다.",
  ],
  "computers.project.keep": ["Keep", "유지"],
  "computers.project.keeping": ["Keeping…", "적용하는 중…"],
  "computers.project.kept.here": [
    "The plan of this computer is kept.",
    "이 컴퓨터의 계획을 유지합니다.",
  ],
  "computers.project.kept.there": [
    "The plan of {computer} is kept.",
    "{computer}의 계획을 유지합니다.",
  ],

  // ---- the switch ----
  "computers.reachable": ["Stay reachable", "항상 연결 가능"],
  "computers.reachable.note": [
    "LEMON’s host starts when you sign in, without a window, and the paired computers reach this one; without it they see this computer only while LEMON is open.",
    "로그인할 때 LEMON 호스트가 창 없이 시작되어 페어링한 컴퓨터가 이 컴퓨터에 연결할 수 있고, 끄면 LEMON이 열려 있는 동안에만 연결할 수 있습니다.",
  ],
} as const satisfies Texts;
