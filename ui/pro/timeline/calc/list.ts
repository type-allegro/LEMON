// The list of events (docs/desktop.md section 14.6): the newest first, in groups by day. A row is made
// when the virtual list asks for it, so 50,000 events cost no more than their filter.
import type { AppEvent } from "../../../../shared/app.ts";
import { dayStart } from "./axis.ts";
import { eventIndex, firstIndex, whoOf, type Who } from "./events.ts";
import type { Timeline } from "./model.ts";

export type EventKind = AppEvent["kind"];

/** What is shown; null for everything. */
export interface EventFilter {
  who: ReadonlySet<Who> | null;
  kinds: ReadonlySet<EventKind> | null;
}

/** A day and its first row, which is its head when it has one. */
export interface ListDay {
  start: number;
  row: number;
  count: number;
  head: boolean;
}

export interface EventList {
  /** The rows, heads of days included. */
  length: number;
  days: readonly ListDay[];
  /** The events that pass the filter, in the order of time. */
  events: readonly AppEvent[];
}

export type ListRow =
  | { type: "day"; key: string; day: ListDay }
  | { type: "event"; key: string; event: AppEvent; who: Who };

/** What the filters offer: who and which kinds there are, with their numbers. */
export interface FilterChoices {
  who: ReadonlyMap<Who, number>;
  kinds: ReadonlyMap<EventKind, number>;
}

export function choicesOf(model: Timeline): FilterChoices {
  const who = new Map<Who, number>();
  const kinds = new Map<EventKind, number>();
  for (const event of model.events) {
    const by = whoOf(event);
    who.set(by, (who.get(by) ?? 0) + 1);
    kinds.set(event.kind, (kinds.get(event.kind) ?? 0) + 1);
  }
  return { who, kinds };
}

/** `today`: the day whose events are the newest ones without a head that says so. */
export function listOf(
  model: Timeline,
  { who, kinds }: EventFilter,
  today: number | null = null,
): EventList {
  const events =
    who || kinds
      ? model.events.filter(
          (event) => (!kinds || kinds.has(event.kind)) && (!who || who.has(whoOf(event))),
        )
      : model.events;
  const days: ListDay[] = [];
  let row = 0;
  for (let end = events.length; end > 0;) {
    const start = dayStart(events[end - 1]!.at);
    const first = eventIndex(events, start);
    const head = start !== today;
    days.push({ start, row, count: end - first, head });
    row += end - first + (head ? 1 : 0);
    end = first;
  }
  return { length: row, days, events };
}

/** The heads down to the day at `place`, its own too. Only the newest day can be without one. */
const headsTo = (days: readonly ListDay[], place: number) => place + (days[0]?.head ? 1 : 0);

/** The row at `index`, null outside of the list. */
export function rowAt(list: EventList, index: number): ListRow | null {
  if (index < 0 || index >= list.length) return null;
  const { days, events } = list;
  const place = firstIndex(days.length, (i) => days[i]!.row > index) - 1;
  const day = days[place]!;
  if (day.head && day.row === index) return { type: "day", key: `day:${day.start}`, day };
  // Each head before the row stands between it and the newest event.
  const event = events[events.length - 1 - (index - headsTo(days, place))]!;
  return { type: "event", key: `event:${event.id}`, event, who: whoOf(event) };
}

/** The event at `index`, or the next one from there downwards (1) or upwards (-1). */
export function eventNear(list: EventList, index: number, step: 1 | -1): AppEvent | null {
  for (let i = index; i >= 0 && i <= list.length; i += step) {
    const row = rowAt(list, i);
    if (row?.type === "event") return row.event;
  }
  return null;
}

/**
 * The row of the last event up to `at` (null: now), -1 when there is none. Of several at that same
 * moment it is the one with the number `id`.
 */
export function rowOf(list: EventList, at: number | null, id: number | null = null): number {
  const { days, events } = list;
  let index = (at === null ? events.length : eventIndex(events, at + 1)) - 1;
  if (index < 0) return -1;
  for (let i = index; i >= 0 && events[i]!.at === at; i--) if (events[i]!.id === id) index = i;
  const start = events[index]!.at;
  const place = days.findIndex((day) => day.start <= start);
  return events.length - 1 - index + headsTo(days, place);
}
