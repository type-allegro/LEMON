// What connecting an agent says of its files. The path stands beside each sentence.
import type { Texts } from "../../shared/texts.ts";

export const connect = {
  "connect.problem.busy": [
    "Another program keeps changing this file. Close it, then try again.",
    "다른 프로그램이 이 파일을 계속 변경하고 있습니다. 그 프로그램을 닫은 뒤 다시 시도하세요.",
  ],
  "connect.problem.chain": [
    "This file is a link to another link. Point it at the file itself, then try again.",
    "다른 링크를 가리키는 링크입니다. 파일을 바로 가리키게 고친 뒤 다시 시도하세요.",
  ],
  "connect.problem.changed": [
    "LEMON’s entries in this file were changed or removed. Connect again to restore them.",
    "이 파일에서 LEMON 항목이 변경되었거나 지워졌습니다. 복원하려면 다시 연결하세요.",
  ],
  "connect.problem.folder": [
    "The folder of this file is read-only. Make it writable, then try again.",
    "이 파일의 폴더가 읽기 전용입니다. 쓸 수 있게 바꾼 뒤 다시 시도하세요.",
  ],
  "connect.problem.notWritten": [
    "The system did not let LEMON change this file ({code}). Try again later.",
    "시스템이 이 파일을 변경하지 못하게 했습니다({code}). 나중에 다시 시도하세요.",
  ],
  "connect.problem.nowhere": [
    "This is a link to a file that does not exist. Create the file or remove the link, then try again.",
    "없는 파일을 가리키는 링크입니다. 파일을 만들거나 링크를 지운 뒤 다시 시도하세요.",
  ],
  "connect.problem.readOnly": [
    "This file is read-only. Make it writable, then try again.",
    "읽기 전용 파일입니다. 쓸 수 있게 바꾼 뒤 다시 시도하세요.",
  ],
  "connect.problem.rule": [
    "This rule was changed after LEMON wrote it, so LEMON leaves it. Delete it if you do not need it.",
    "LEMON이 쓴 뒤에 변경된 규칙이라서 그대로 둡니다. 필요 없으면 직접 지우세요.",
  ],
  "connect.problem.unreadable": [
    "LEMON cannot read this file. Fix it, then try again.",
    "LEMON이 이 파일을 읽을 수 없습니다. 파일을 고친 뒤 다시 시도하세요.",
  ],
  "connect.signIn.close": [
    "The sign-in did not finish. Press Enter to close this window.",
    "로그인을 마치지 못했습니다. Enter 키를 누르면 창이 닫힙니다.",
  ],
  "connect.signIn.failed": [
    "LEMON could not open a terminal. To sign in, run {command} in one.",
    "LEMON이 터미널을 열지 못했습니다. 로그인하려면 터미널에서 {command} 명령을 실행하세요.",
  ],
  "connect.notInstalled": [
    "This agent is not installed. Install it, then try again.",
    "설치되지 않은 에이전트입니다. 설치한 뒤 다시 시도하세요.",
  ],
} as const satisfies Texts;
