// The texts of the shared parts (ui/base).
import type { Texts } from "../../shared/texts.ts";

export const parts = {
  "parts.copy": ["Copy", "복사"],
  "parts.copied": ["Copied", "복사됨"],
  "parts.copyFailed": ["Could not copy", "복사하지 못함"],
  "parts.dialog.close": ["Close", "닫기"],
  "parts.tab.close": ["Close {name}", "{name} 닫기"],
  "parts.field.send": ["Send", "보내기"],
  "parts.size": [{ one: "{size} pixel", other: "{size} pixels" }, "{size}픽셀"],
  "parts.loading": ["Loading…", "불러오는 중…"],
  "parts.again": ["Try again", "다시 시도"],
  "parts.counts": ["{added} added, {removed} removed", "{added}줄 추가, {removed}줄 삭제"],
  "parts.waiting": ["{count} waiting for you", "답 대기 {count}개"],
  "parts.time.now": ["now", "방금"],
  "parts.time.less": ["under 1 min", "1분 미만"],
  "parts.time.minutes": ["{count} min", "{count}분"],
  "parts.time.hours": ["{hours} h {minutes} min", "{hours}시간 {minutes}분"],
  "parts.time.days": [{ one: "{count} day", other: "{count} days" }, "{count}일"],
  "parts.line.added": ["Added", "추가"],
  "parts.line.removed": ["Removed", "삭제"],

  "parts.howToCall.title": [
    "Call LEMON from your conversation",
    "쓰던 대화에서 LEMON을 호출하세요",
  ],
  "parts.howToCall.note": [
    "Its plan and requests appear here.",
    "그 대화의 계획과 요청이 여기에 표시됩니다.",
  ],
  "parts.notConnected.title": ["No agent is connected", "연결된 에이전트가 없습니다"],
  "parts.notConnected.note": [
    "LEMON has to be connected to Claude Code, Codex or Cursor before a conversation can call it.",
    "대화에서 LEMON을 호출하려면 먼저 Claude Code, Codex, Cursor 중 하나와 연결해야 합니다.",
  ],
  "parts.notConnected.open": ["Connect an agent", "에이전트 연결"],
} as const satisfies Texts;
