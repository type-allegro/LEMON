// What the program was started for (docs/desktop.md sections 5.6, 10.9, 18.4 and 18.6), and what it says
// to the LEMON that runs already. Pure.
import type { CallId } from "../../shared/app.ts";
import { TOOLS } from "../agents/names.ts";

/** A conversation that called, and when the person did: of several the last one is shown. */
export interface Called {
  id: CallId;
  at: number;
}

export interface Asked {
  /** Only `open` opens a window. */
  to: "open" | "version" | "disconnect" | "quit" | "reachable";
  /** The conversation whose hook started the program. */
  call: Called | null;
}

/** With this word the program that installed an update starts LEMON again (section 18.6). */
export const UPDATED = "--updated";
/** With this word the system starts LEMON when the person signs in (section 10.9). */
export const REACHABLE = "--reachable";

/** As the host takes it: it is the name of a file. */
const CONVERSATION = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/;

/** `<agent>/<conversation>`, or null for anything else. */
export function callId(text: unknown): CallId | null {
  if (typeof text !== "string") return null;
  const [agent, conversation, ...more] = text.split("/");
  const known = TOOLS.some((tool) => tool === agent);
  return known && more.length === 0 && CONVERSATION.test(conversation ?? "") ? text : null;
}

/** `<agent>/<conversation>@<time>`, or null for anything else. Without a time the call is of `now`. */
export function calledOf(text: unknown, now = Date.now()): Called | null {
  if (typeof text !== "string") return null;
  const [name, time = String(now), ...more] = text.split("@");
  const id = callId(name);
  return id && more.length === 0 && /^\d{1,15}$/.test(time) ? { id, at: Number(time) } : null;
}

/** The same as one word: for the next program, or the window that is there. */
export const wordOf = ({ id, at }: Called): string => `${id}@${at}`;

/**
 * The `words` of this program for the next one, which is started when this one is gone and shows `call`.
 * What Chromium was started with stays.
 */
export function wordsForNext(words: readonly string[], call: Called | null): string[] {
  const kept = words.filter(
    (word, n) =>
      word !== UPDATED &&
      word !== REACHABLE &&
      word !== "--call" &&
      !word.startsWith("--call=") &&
      words[n - 1] !== "--call",
  );
  return call ? [...kept, "--call", wordOf(call)] : kept;
}

/** Words nobody knows are passed over: Chromium and the system add their own. */
export function readArguments(words: readonly string[], now = Date.now()): Asked {
  const has = (word: string) => words.includes(word);
  const at = words.indexOf("--call");
  const joined = words.find((word) => word.startsWith("--call="))?.slice("--call=".length);
  return {
    to: has("--version")
      ? "version"
      : has("--disconnect")
        ? "disconnect"
        : has("--quit")
          ? "quit"
          : has(REACHABLE)
            ? "reachable"
            : "open",
    call: calledOf(at < 0 ? joined : words[at + 1], now),
  };
}

/** What this program says to the LEMON that runs already, in whose place it wanted to start. */
export const messageOf = ({ to, call }: Asked): Record<string, unknown> =>
  to === "reachable" ? { reachable: true } : { call: call && wordOf(call) };

/** What a LEMON that runs does when it hears that. */
export type Wish = { do: "nothing" } | { do: "quit" } | { do: "show"; call: Called | null };

export function wishOf(sent: unknown): Wish {
  const { quit, again, reachable, call } = (sent ?? {}) as Record<string, unknown>;
  // Who closes a window asks until it is gone, and does not mean the one after it.
  if (quit === true) return { do: again === true ? "nothing" : "quit" };
  return reachable === true ? { do: "nothing" } : { do: "show", call: calledOf(call) };
}
