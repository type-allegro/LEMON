// What the host says of `Run its checks` (section 12.2).
import type { Texts } from "../../shared/texts.ts";

export const checks = {
  "check.refused.noFolder": [
    "The folder of this project is not there.",
    "이 프로젝트의 폴더가 없습니다.",
  ],
  "check.refused.none": [
    "LEMON found no checks in this project.",
    "이 프로젝트에서 실행할 검사를 찾지 못했습니다.",
  ],
  "check.refused.notStarted": [
    "LEMON can stop only a check that was started here.",
    "LEMON은 여기서 시작한 검사만 중지할 수 있습니다.",
  ],
  "check.refused.running": [
    "{command} is still running. Stop it first.",
    "{command} 검사가 아직 실행 중입니다. 먼저 중지하세요.",
  ],
  "check.refused.unknown": [
    "This check is not in LEMON any more.",
    "이 검사는 LEMON에 더 이상 없습니다.",
  ],
  "event.check.closed": ["Stopped when LEMON closed: {command}", "LEMON이 닫혀 중지됨: {command}"],
  "event.check.late": ["Stopped after 10 minutes: {command}", "10분이 지나 중지됨: {command}"],
  "event.check.stopped": ["Stopped: {command}", "중지됨: {command}"],
} as const satisfies Texts;
