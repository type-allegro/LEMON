// The messages of the person to work that was started in the app (docs/desktop.md section 14.7). One
// that is on its way is on screen at once and stays until the host recorded it. One that did not
// arrive stands in its field again, and so does one that its agent has not confirmed, for as long as
// that is so (section 12.10).
import { create } from "zustand";
import type { AppEvent, Call } from "../../../shared/app.ts";
import { decide, useDecisions } from "../../state/decide.ts";
import { useView } from "../../state/view.ts";
import { isLost } from "../timeline/calc/index.ts";
import { recordedAs, saidIn, type Part } from "./calc/work.ts";

export interface Sending {
  id: string;
  /** Its conversation: the name of that changes when its agent begins it again. */
  session: number;
  text: string;
  /** The last event of this conversation that was known when it was sent. */
  after: number;
  /** Its own, once the host recorded it. */
  event: number | null;
  /** Where it was written, and how. */
  field: string;
  written: string;
  /** It stands there again, because its agent has not confirmed it. */
  isBack: boolean;
}
/** Those on their way, and the last ones that the host recorded: an agent can end before it reads one. */
export const useSending = create<{ all: readonly Sending[] }>(() => ({ all: [] }));

/** So many of the recorded ones are kept. */
const KEPT = 20;

/** What was typed meanwhile stays behind it. */
function giveBack({ field, written }: Sending): void {
  const { typed, type } = useView.getState();
  type(field, [written, typed[field]].filter(Boolean).join("\n"));
}

/** Its agent has it after all: it leaves the field, unless the person changed it there. */
function takeOut({ field, written }: Sending): void {
  const { typed, type } = useView.getState();
  const now = typed[field] ?? "";
  if (now === written) type(field, "");
  else if (now.startsWith(`${written}\n`)) type(field, now.slice(written.length + 1));
}

/**
 * `events` of some work of these `calls` are known now: a message among them is on its way no more, and
 * one that did not arrive stands in its field again, once.
 */
export function settle(events: readonly AppEvent[], calls: readonly Call[]): void {
  const { all } = useSending.getState();
  if (all.length === 0) return;
  const found = new Map<Sending, number>();
  const here = new Set(events.map(({ call }) => call));
  for (const { id, session } of calls) {
    const own = all.filter((one) => one.session === session);
    if (!here.has(id) || own.length === 0) continue;
    for (const [one, event] of recordedAs(own, saidIn(events, id))) found.set(one, event);
  }
  const told = new Map(events.map((event) => [event.id, event]));
  const rest: Sending[] = [];
  const back: Sending[] = [];
  const arrived: Sending[] = [];
  for (const one of all) {
    const event = found.get(one) ?? one.event;
    const now = event === null ? undefined : told.get(event);
    const lost = now !== undefined && isLost(now);
    const isBack = now === undefined ? one.isBack : lost || now.unsure !== undefined;
    if (isBack && !one.isBack) back.push(one);
    if (one.isBack && !isBack) arrived.push(one);
    if (lost) continue;
    rest.push(event === one.event && isBack === one.isBack ? one : { ...one, event, isBack });
  }
  if (rest.length === all.length && rest.every((one, at) => one === all[at])) return;
  const recorded = rest.filter(({ event }) => event !== null).slice(-KEPT);
  useSending.setState({ all: rest.filter((one) => one.event === null || recorded.includes(one)) });
  arrived.forEach(takeOut);
  // The last one first: in the field they stand in the order they were written in.
  back.reverse().forEach(giveBack);
}

/**
 * The field for the next message to an agent of the work `task`. What is typed belongs to the agent and
 * not to its conversation: in a copy another one can go on for it, and a new one has its own name only
 * after some seconds.
 */
export const fieldOf = (
  task: string,
  { letter, call }: Pick<Part, "letter" | "call">,
  session: number | null,
): string => `start.tell:${letter === null ? (session ?? call) : `${task} ${letter}`}`;

/** How many messages of each conversation are decided: the next one is a decision of its own. */
const useDecided = create<Record<number, number>>(() => ({}));
const keyOf = (session: number | null, decided: Record<number, number>): string =>
  `start.tell:${session}:${decided[session ?? 0] ?? 0}`;
export const useTellKey = (session: number | null): string =>
  useDecided((decided) => keyOf(session, decided));
const isDecided = (session: number) =>
  useDecided.setState((decided) => ({ [session]: (decided[session] ?? 0) + 1 }));

/** Sends what stands in the field. When the host does not take it, it stands there again. */
export async function tell(field: string, session: number, after: number): Promise<void> {
  const written = useView.getState().typed[field] ?? "";
  const text = written.trim();
  if (text === "") return;
  const id = crypto.randomUUID();
  const sent: Sending = { id, session, text, after, event: null, field, written, isBack: false };
  useSending.setState(({ all }) => ({ all: [...all, sent] }));
  useView.getState().type(field, "");
  const key = keyOf(session, useDecided.getState());
  if (await decide(key, "session.send", { session, text })) {
    isDecided(session);
    return;
  }
  if (useDecisions.getState()[key]?.problem?.code === "session.refused.unanswered") {
    // It can be confirmed yet: its event says how that stands, under the message itself.
    isDecided(session);
    return;
  }
  // Its event can have told already that it did not arrive.
  const { all } = useSending.getState();
  if (!all.some((one) => one.id === id)) return;
  useSending.setState({ all: all.filter((one) => one.id !== id) });
  giveBack(sent);
}
