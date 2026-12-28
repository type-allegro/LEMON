// The table of decisions as calculations (docs/desktop.md section 12.9): which decisions hold at a
// moment, which of them are open, and how their words and times are written.
import type { Decision, DecisionStatus, Tool } from "../../../shared/journal.ts";
import { AGENTS } from "../../base/product.ts";
import type { Language } from "../../l10n/index.ts";
import { wordsOf, type Words } from "../../common/asks/markdown.ts";
import { dayStart, timeText } from "../timeline/calc/index.ts";

/** Whether it was an agent, and not the person or a program. */
export const isAgent = (actor: string): actor is Tool => actor in AGENTS;

/** `open`: an assumption nobody confirmed. */
export type EntryState = "open" | "settled" | "replaced" | "retired";
/** Where it comes from. An assumption stays one until the person confirms it or changes it. */
export type From = "person" | "confirmed" | "assumption";

const ORDER: readonly From[] = ["assumption", "person", "confirmed"];

export interface Entry {
  decision: Decision;
  state: EntryState;
  from: From;
  /** When it was assumed, or settled. */
  when: number;
}

export interface Ledger {
  /** What holds: the open ones, what the person decided, what the person confirmed; each the newest first. */
  current: Entry[];
  /** What was replaced or retired, the last one first. */
  former: Entry[];
}

/** The decisions of the project at `at`, null for now. */
export function ledgerOf(decisions: readonly Decision[], at: number | null): Ledger {
  const until = at ?? Infinity;
  const made = new Map(decisions.map(({ id, created }) => [id, created]));
  const current: Entry[] = [];
  const former: { entry: Entry; ended: number }[] = [];
  for (const decision of decisions) {
    const { status, actor, created, confirmed, replacedBy } = decision;
    if (created > until) continue;
    const isConfirmed = confirmed !== null && confirmed <= until;
    const from = isConfirmed ? "confirmed" : actor === "person" ? "person" : "assumption";
    const when = isConfirmed ? confirmed : created;
    // It holds until the decision that took its place was made. Of a retired one nobody kept when.
    const ended = status === "replaced" ? (made.get(replacedBy ?? 0) ?? when) : when;
    if ((status === "replaced" && ended <= until) || status === "retired")
      former.push({ entry: { decision, state: status, from, when }, ended });
    else
      current.push({
        ...{ decision, from, when },
        state: from === "assumption" ? "open" : "settled",
      });
  }
  const place = ({ from }: Entry) => ORDER.indexOf(from);
  current.sort((a, b) => place(a) - place(b) || b.when - a.when || b.decision.id - a.decision.id);
  former.sort((a, b) => b.ended - a.ended || b.entry.decision.id - a.entry.decision.id);
  return { current, former: former.map(({ entry }) => entry) };
}

/** What the host takes from the person: it refuses to touch what does not hold any more. */
export const changeable = (status: DecisionStatus): { confirm: boolean; change: boolean } => ({
  confirm: status === "assumption",
  change: status === "assumption" || status === "confirmed" || status === "decided",
});

/** The words of a decision. They stand in a table and as a title, so they have no last full stop. */
export function wordsIn(value: string): Words[] {
  const words = wordsOf(value.trim());
  const last = words.at(-1);
  if (last?.kind === "text") last.text = last.text.replace(/(?<!\.)\.$/, "");
  return words.filter(({ text }) => text !== "");
}

/** Making one takes longer than writing hundreds of days with it. */
const MONTH = new Intl.DateTimeFormat("en", { month: "short" });
const two = (n: number) => String(n).padStart(2, "0");

/** Today the time, else the day as the approved screen writes it: `3 Dec`, `12.03`. */
export function whenText(at: number, now: number, language: Language): string {
  if (dayStart(at) === dayStart(now)) return timeText(at);
  const date = new Date(at);
  const year = date.getFullYear();
  const isOld = year !== new Date(now).getFullYear();
  if (language === "ko") {
    const day = `${two(date.getMonth() + 1)}.${two(date.getDate())}`;
    return isOld ? `${year}.${day}` : day;
  }
  return `${date.getDate()} ${MONTH.format(at)}${isOld ? ` ${year}` : ""}`;
}
