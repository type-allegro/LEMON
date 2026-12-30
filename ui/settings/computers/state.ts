// What a row of the page says of a paired computer (docs/desktop.md section 14.13).
import type { Computer } from "../../../shared/bridge.ts";
import { timeOfDay } from "../../../shared/time.ts";
import { currentLanguage, t, tc } from "../../l10n/index.ts";

/** `14:31`, and with its day when that is another one. */
export function momentText(at: number): string {
  const date = new Date(at).toDateString() !== new Date().toDateString();
  return timeOfDay(at, currentLanguage(), { date });
}

/** In the order of the row: the state, when it was seen while it is away, why it was refused. */
export function saidOf({ state, seen, why }: Computer) {
  return {
    state: t(`computers.state.${state}`),
    seen:
      state !== "away"
        ? null
        : seen === null
          ? t("computers.unseen")
          : t("computers.seen", { at: momentText(seen) }),
    why: state === "refused" && why ? tc(why) : null,
  };
}

/**
 * The computers that were paired between two lists: those that are new, and the one that was paired
 * again (`replaced`) and kept its key, once it is not refused any more.
 */
export function pairedSince(
  before: readonly Computer[],
  now: readonly Computer[],
  replaced?: string,
): Computer[] {
  return now.filter((one) => {
    const was = before.find(({ ref }) => ref === one.ref);
    if (!was) return true;
    return one.ref === replaced && was.state === "refused" && one.state !== "refused";
  });
}
