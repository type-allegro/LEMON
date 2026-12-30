// The texts of the time board of Pro (docs/canvas-timeline.md section 6). The words are those of
// docs/design/canvas-timeline/copy.csv.
import type { Texts } from "../../shared/texts.ts";

export const timeBoard = {
  "board.line": ["Viewing", "보는 시점"],
  "board.now": ["{time} now", "{time} 지금"],
  "board.silent": ["No updates since {time}", "{time} 이후 응답 없음"],
  "board.done": ["{plan} done", "{plan} 완료"],
  "board.about": ["about {minutes} min", "약 {minutes}분"],
  "board.waiting": ["Waiting for you", "내 답 대기"],

  "board.does.read": ["Reading", "읽는 중"],
  "board.does.plan": ["Planning", "계획 중"],
  "board.does.edit": ["Editing", "수정 중"],
  "board.does.check": ["Testing", "테스트 중"],
  "board.does.failed": ["Test failed", "테스트 실패"],
  "board.does.bench": ["Measuring", "재는 중"],
  "board.does.idle": ["Idle", "대기 중"],
  "board.does.turn": ["Waiting its turn", "순서 대기"],
  "board.does.silent": ["No updates", "응답 없음"],

  "board.saves": ["Saves", "저장"],
  "board.checks": ["Tests", "테스트"],
  "board.decisions": ["Decisions", "결정"],
  "board.check.count": ["Tests {passed}/{total}", "테스트 {passed}/{total}"],

  "board.smaller": ["Smaller", "작게"],
  "board.larger": ["Larger", "크게"],
  "board.span": ["Time shown", "보이는 시간"],
  "board.hours": ["{hours} h", "{hours}시간"],
  "board.all": ["Show all", "전체 보기"],
  "board.whole": ["Total time", "전체 시간"],
} as const satisfies Texts;
