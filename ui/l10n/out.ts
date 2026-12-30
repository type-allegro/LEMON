// The texts of a command and of what it wrote (docs/inside.md section 10). What a command wrote is
// shown as it is and never translated.
import type { Texts } from "../../shared/texts.ts";

export const out = {
  "out.title": ["Commands", "명령"],
  "out.press": ["Output", "출력"],
  "out.of": ["Output of {command}", "{command}의 출력"],
  // What a screen reader says of a row.
  "out.row": [
    "Output of {command}, {stands}, {at, time}",
    "{command}의 출력, {stands}, {at, time}",
  ],
  "out.all": ["Show all", "전체 보기"],
  "out.less": ["Show less", "접기"],

  "out.stands.running": ["Running", "실행 중"],
  "out.stands.passed": ["Succeeded", "성공"],
  "out.stands.failed": ["Failed", "실패"],
  "out.stands.denied": ["Denied", "거부됨"],
  "out.stands.ended": ["Ended", "종료됨"],

  // The line above the output: what the record has.
  "out.running": ["Still running", "아직 실행 중"],
  "out.exit": ["Exit {code}", "종료 코드 {code}"],
  "out.took.seconds": ["Ran {time} s", "{time}초 실행"],
  "out.took.minutes": ["Ran {minutes} min {seconds} s", "{minutes}분 {seconds}초 실행"],
  "out.took.hours": ["Ran {hours} h {minutes} min", "{hours}시간 {minutes}분 실행"],
  "out.before": ["The first {size} are not shown", "앞부분 {size|은/는} 표시하지 않습니다"],
  "out.none": ["The record has no output", "기록에 출력이 없습니다"],
  "out.empty": ["It wrote nothing", "출력한 내용이 없습니다"],
} as const satisfies Texts;
