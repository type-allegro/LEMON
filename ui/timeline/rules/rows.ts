// What the tab of the saved answers draws (docs/design/canvas-timeline/SPEC.md 8.11): when each rule
// let something pass, when the person was asked all the same, and which decisions hold.
import type { AppEvent, AppRequest } from "../../../shared/app.ts";
import type { Decision } from "../../../shared/journal.ts";
import type { Approval, ApprovalRule } from "../../../shared/session.ts";
import { ledgerOf, type Entry } from "../../pro/decisions/ledger.ts";

const MINUTE = 60_000;

/** The time on screen: from `from` to the line, which stands at `now`. */
export interface Seen {
  from: number;
  now: number;
}

/** How much is drawn after the line. */
export const AFTER = 7 * MINUTE;
/** A day on which nothing happened yet shows this much of it. */
const LEAST = 60 * MINUTE;

/** From the first event of the day on. `since`: the beginning of the day. */
export function seenOf(events: readonly AppEvent[], since: number, now: number): Seen {
  const first = events.find(({ at }) => at >= since && at <= now);
  return { from: first?.at ?? Math.max(since, now - LEAST), now };
}

const isIn = (at: number, { from, now }: Seen) => at >= from && at <= now;

// ---- what passes without asking ----------------------------------------------------------------

/** The rules that last: those of one conversation end with it. */
export const lasting = (rules: readonly ApprovalRule[], now: number): ApprovalRule[] =>
  rules.filter(({ session, created }) => session === null && created <= now);

/** When each rule answered in place of the person, by its ID, the oldest first. */
export function passesOf(approvals: readonly Approval[], seen: Seen): Map<string, number[]> {
  const passes = new Map<string, number[]>();
  for (const { decidedBy, rule, decided } of approvals) {
    if (decidedBy !== "rule" || rule === null || decided === null || !isIn(decided, seen)) continue;
    const own = passes.get(rule);
    if (own) own.push(decided);
    else passes.set(rule, [decided]);
  }
  for (const own of passes.values()) own.sort((a, b) => a - b);
  return passes;
}

// ---- what always asks --------------------------------------------------------------------------

/** A time in which the person was asked. `to` null: nobody answered by then. */
export interface Wait {
  from: number;
  to: number | null;
}

/** The waits as they stood at the line; one that began before the day is cut at its beginning. */
const drawn = (waits: readonly Wait[], { from: first, now }: Seen): Wait[] =>
  waits
    .filter(({ from, to }) => from <= now && (to === null || to >= first))
    .map(({ from, to }) => ({
      from: Math.max(from, first),
      to: to === null || to > now ? null : to,
    }))
    .sort((a, b) => a.from - b.from);

/** The requests for something that cannot be undone. */
export const dangersOf = (approvals: readonly Approval[], seen: Seen): Wait[] =>
  drawn(
    approvals
      .filter(({ risk }) => risk.some(({ severity }) => severity === "danger"))
      .map(({ requested, decided }) => ({ from: requested, to: decided })),
    seen,
  );

/** The host names the wait for putting a result on main so (host/src/app/events/runs.rs). */
const APPLY = "ask.title.apply";

/** The requests to put a result on main. One that waits now may stand in no event yet. */
export function appliesOf(
  events: readonly AppEvent[],
  requests: readonly AppRequest[],
  seen: Seen,
): Wait[] {
  const told = events
    .filter(({ kind, text }) => kind === "wait" && text.code === APPLY)
    .map(({ at, until }): Wait => ({ from: at, to: until }));
  const open = told.some(({ to }) => to === null)
    ? []
    : requests
        .filter(({ kind, state }) => kind === "apply" && state === "open")
        .map(({ at }): Wait => ({ from: at, to: null }));
  return drawn([...told, ...open], seen);
}

// ---- the decisions -----------------------------------------------------------------------------

/** What holds and is the person's: written by them or confirmed. An assumption is neither. */
export const keptOf = (decisions: readonly Decision[], at: number | null): Entry[] =>
  ledgerOf(decisions, at).current.filter(({ from }) => from !== "assumption");

/** When a decision was written and when it was confirmed, as far as that was on this day. */
export const marksOf = ({ created, confirmed }: Decision, seen: Seen): number[] =>
  [created, confirmed].filter((at): at is number => at !== null && isIn(at, seen));

const plain = (text: string) => text.trim().replace(/\s+/g, " ").replace(/\.$/, "").toLowerCase();

/** Whether the same is there already, whatever its spaces, its capitals and its full stop. */
export const isThere = (kept: readonly Entry[], text: string): boolean =>
  kept.some(({ decision }) => plain(decision.value) === plain(text));

/** The host takes a name of at most so many letters for a decision, and the text beside it. */
const NAME = 200;
export const nameFor = (text: string): string => [...text].slice(0, NAME).join("");
