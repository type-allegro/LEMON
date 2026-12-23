import type { Actor } from "../src/shared/journal";

export const ACTOR_LETTER: Record<Actor, string> = {
  "claude-code": "C",
  codex: "X",
  cursor: "U",
  person: "Y",
  git: "G",
  other: "?",
};

/** Offset inside an episode: "00:41" or "1:02:03". */
export function offset(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const sec = String(s % 60).padStart(2, "0");
  const m = Math.floor(s / 60);
  if (m < 60) return `${String(m).padStart(2, "0")}:${sec}`;
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${sec}`;
}
