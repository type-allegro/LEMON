// What a message typed in the composer does (docs/extension.md sections 6.5 and 7.4). The host's
// `session.send` delivers it whatever the session is doing: it steers a running driven turn,
// continues a paused one, and resumes an ended or failed driven session, or an idle or ended
// session of the person's own terminal, with that text. So the window never calls
// `session.resume` before it.
import type { Session } from "../shared/journal";
import { runState } from "../shared/running";

export type MessageRoute = "send" | "wait" | "none";

type Target = Pick<Session, "tool" | "control" | "state" | "process" | "now" | "hooked">;

/**
 * What a message does in a session. The composer's field, its button, the key hint bar and the line
 * of a message that waits say it, and `messageRoute` sends by it.
 */
export type MessageEffect =
  /** The turn that runs reads it before its next step. */
  | "steer"
  /** It starts the next turn. */
  | "turn"
  /** The paused session goes on with it. */
  | "continue"
  /** The session that ended starts again with it. */
  | "resume"
  /**
   * Codex in the person's own terminal reads it at its next tool call, and LEMON goes on with it when
   * the turn ends without one (section 4.13).
   */
  | "atCall"
  /** `Continue in LEMON`: LEMON goes on with a session of the person's own terminal. */
  | "here"
  /** The same, once the turn there has ended. */
  | "atEnd"
  /** The same, once the person has continued the paused turn there and it has ended. */
  | "afterContinue"
  /** Cursor takes messages in its own chat: it is there to copy. */
  | "copy"
  /**
   * A turn runs in a Codex session none of LEMON's hooks has run in, so the host refuses it
   * (section 4.13).
   */
  | "unreachable";

/** `pending` is the count of the session's waiting requests, as for `runState`. */
export function messageEffect(session: Target, pending = 0): MessageEffect {
  const { tool, control, state } = session;
  if (tool === "cursor") return "copy";
  if (tool === "claude-code" && control !== "driven") {
    if (state === "running") return "atEnd";
    return state === "paused" ? "afterContinue" : "here";
  }
  if (tool === "codex" && control !== "driven" && control !== "attached") {
    if (state === "idle" || state === "ended") return "here";
    if (session.hooked === false) return "unreachable";
    return state === "paused" ? "continue" : "atCall";
  }
  switch (runState(session, pending)) {
    case "running":
      return "steer";
    case "idle":
      return "turn";
    case "paused":
      return "continue";
    default:
      return "resume";
  }
}

export type MessageCall = [
  method: "session.send",
  params: { session: number; text: string; change: string },
];

/**
 * `wait` holds the message while Claude Code, seen through hooks, runs a turn in its own window or is
 * paused in it (the host refuses it then); Cursor takes messages in its own chat.
 */
export function messageRoute(session: Target): MessageRoute {
  const effect = messageEffect(session);
  if (effect === "copy") return "none";
  return effect === "atEnd" || effect === "afterContinue" ? "wait" : "send";
}

/** The host calls of one message, in order. */
export function messageCalls(
  session: Target & Pick<Session, "id">,
  text: string,
  change: string,
): MessageCall[] {
  if (messageRoute(session) !== "send") return [];
  return [["session.send", { session: session.id, text, change }]];
}
