import { useCallback } from "react";
import type { Edit } from "../../contract";
import { useApp, useAppStore } from "../context";

/**
 * What `trySend` resolves with when the host took the edit before the link dropped but its reply
 * was lost. It is neither a success nor a refusal: the uncertain banner says what happens next.
 */
export const unsure = Symbol("uncertain");
export type Sent = string | null | typeof unsure;

/** What the panels need to write: the reason writes are off, and one function that sends one edit. */
export function useWriter() {
  const store = useAppStore();
  const away = useApp((s) => s.away);
  /**
   * Sends one edit (instruction false) through the store queue. Resolves null when the host
   * took it, `unsure` when it was sent and its reply was lost with the link, else the sentence
   * to show next to the control that asked.
   */
  const trySend = useCallback(
    async (edit: Edit): Promise<Sent> => {
      const before = store.getState();
      if (before.away) return before.away;
      const seen = new Set(before.notices.map((n) => n.id));
      const done = await before.editOutcome(edit, false);
      if (done.ok) return null;
      if (done.uncertain) return unsure;
      const fresh = store.getState().notices.filter((n) => !seen.has(n.id));
      return fresh.at(-1)?.text ?? "The host did not accept this change.";
    },
    [store],
  );
  /**
   * `trySend` for a control that has nothing to wait for: an edit that may still be applied
   * counts as taken, and no error shows next to the control.
   */
  const send = useCallback(
    async (edit: Edit): Promise<string | null> => {
      const sent = await trySend(edit);
      return sent === unsure ? null : sent;
    },
    [trySend],
  );
  return { away, send, trySend };
}
