// What a request says of its command and its risk (docs/extension.md sections 8.1 and 8.5): one
// choice of words for the card, its rule form, the approval notification, the APPROVALS view and
// the request's row in the session window.
import type { Coded } from "./journal";
import type { Approval } from "./session";

/** The sentence of a request no risk rule matched, when nothing else can be said of it. */
const NO_RULE: Coded = {
  code: "approval.noRisk",
  args: {},
  text: "No risk rule matches this request",
};

export interface Said {
  /** What the host read that the command does here: `Deletes src`, `Only reads`. */
  does: Coded[];
  /**
   * Said in the place of the risks when there are none and `does` is empty: that no rule matched,
   * and nothing about what the command does. Null when there is something better to say.
   */
  none: Coded | null;
}

/**
 * The words of a request beside its risk signals. A host that says nothing of the command (an older
 * one) is not guessed for: an empty list of risks means that no rule matched, and no more.
 */
export function saidOf({ risk, detail }: Pick<Approval, "risk" | "detail">): Said {
  const does = detail.does ?? [];
  return { does, none: risk.length === 0 && does.length === 0 ? NO_RULE : null };
}
