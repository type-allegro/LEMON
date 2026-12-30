// The texts of a usage limit that ended a turn (docs/inside.md section 10): the word of its step and of
// its conversation, what stands at the end of the conversation, the notification at the end of the
// limit, and why none was set.
import type { Texts } from "../../shared/texts.ts";

export const limit = {
  // In the place of the state of a step, and of `Idle` for a conversation.
  "kit.state.limit": ["Usage limit reached", "사용량 한도 도달"],
  // Where a block has no room for it.
  "limit.word": ["Usage limit", "사용량 한도"],

  // Below the sentence of the agent. `{time}` has the day too when it is not today.
  "limit.tell": ["Tell me at {time}", "{time}에 알림 받기"],
  "limit.told": ["LEMON tells you at {time}", "LEMON이 {time}에 알립니다"],
  "limit.cancel": ["Cancel", "취소"],
  "limit.until": ["The limit ends at {time}", "한도가 {time}에 풀립니다"],
  "limit.over": ["The limit ended at {time}", "한도가 {time}에 풀렸습니다"],

  // The notification.
  "limit.notice": ["{agent} is free again: {title}", "{agent}의 한도가 풀렸습니다: {title}"],
  "limit.notice.untitled": ["{agent} is free again", "{agent}의 한도가 풀렸습니다"],

  // Why it was not set.
  "limit.refused.unknown": [
    "LEMON does not know this conversation any more.",
    "LEMON이 이 대화를 더 이상 찾을 수 없습니다.",
  ],
  "limit.refused.none": [
    "This conversation is not at a usage limit any more.",
    "이 대화는 이제 사용량 한도 상태가 아닙니다.",
  ],
  "limit.refused.past": ["This time has passed already.", "이미 지난 시각입니다."],
  "limit.refused.far": [
    "LEMON sets a notification at most {days, raw} days ahead.",
    "알림은 최대 {days, raw}일 뒤까지 설정할 수 있습니다.",
  ],
  "limit.refused.many": [
    "{most, raw} notifications wait already. Cancel one of them first.",
    "이미 알림 {most, raw}개가 설정되어 있습니다. 먼저 하나를 취소하세요.",
  ],
  "limit.refused.kept": [
    "This could not be saved. Try again.",
    "저장하지 못했습니다. 다시 시도하세요.",
  ],
} as const satisfies Texts;
