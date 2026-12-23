// What the timeline does not have (docs/extension.md section 6.4): the events between two pages, and
// those of an episode whose page is not loaded. Its steps are here, so without a word about it the
// timeline would read as if nothing else had happened.
import type { ReactNode } from "react";
import type { Episode, JournalEvent } from "../../src/shared/journal";
import type { EventGap } from "../../src/shared/messages";
import { timeOfDay } from "../../src/shared/time";
import { currentLanguage, t } from "../l10n";
import { Control, Icon } from "./Parts";
import type { Selected, Send } from "./presentation";

/** A gap with the events at its edges. */
export interface Missing extends EventGap {
  last: JournalEvent;
  next: JournalEvent;
}

export function missingOf({ events, gaps = [] }: Pick<Selected, "events" | "gaps">): Missing[] {
  return gaps.flatMap((gap) => {
    const last = events.find(({ id }) => id === gap.after);
    const next = events.find(({ id }) => id === gap.before);
    return last && next ? [{ ...gap, last, next }] : [];
  });
}

/** Two moments, told apart by their seconds or their days where the minutes would not. */
function moments(from: number, to: number): { from: string; to: string } {
  const language = currentLanguage();
  const date = new Date(from).toDateString() !== new Date(to).toDateString();
  const same = timeOfDay(from, language) === timeOfDay(to, language);
  const write = (at: number) => timeOfDay(at, language, { date, seconds: same && !date });
  return { from: write(from), to: write(to) };
}

/** `The events between 2:02 PM and 3:10 PM are not loaded. Load them`, as a row of a list. */
export function GapRow({
  gap,
  selected,
  send,
}: {
  gap: Missing;
  selected: Pick<Selected, "host" | "session">;
  send: Send;
}) {
  const { after, before, state, reason, last, next } = gap;
  const load = () =>
    send({ type: "loadGap", host: selected.host, session: selected.session.id, after, before });
  return (
    <li className="session-gap" data-gap={`${after}-${before}`}>
      <Icon name="ellipsis" />
      <span>
        {t("session.gap.between", moments(last.at, next.at))}
        {state === "failed" && reason ? ` ${reason}` : ""}{" "}
        {state === "loading" ? (
          <span role="status">{t("session.gap.loading")}</span>
        ) : (
          <Control className="link" onClick={load}>
            {t(state === "failed" ? "session.gap.again" : "session.gap.load")}
          </Control>
        )}
      </span>
    </li>
  );
}

/**
 * What of an episode is not loaded: all of its events, or the first of them; null when neither is
 * known. A gap between two events that are loaded has a row of its own.
 */
export function missingIn(
  episode: Episode,
  { events, hasEarlier }: Pick<Selected, "events" | "hasEarlier">,
  gaps: readonly Missing[],
): "all" | "start" | null {
  const first = events[0];
  const open = [
    ...(hasEarlier && first ? [{ last: null, next: first }] : []),
    ...gaps.map(({ last, next }) => ({ last, next })),
  ];
  if (open.length === 0) return null;
  const { instruction, started } = episode;
  const some = events.some((event) => event.episode === episode.id);
  if (instruction === null)
    return !some && open.some(({ last, next }) => started > (last?.at ?? 0) && started < next.at)
      ? "all"
      : null;
  if (!open.some(({ last, next }) => instruction > (last?.id ?? 0) && instruction < next.id))
    return null;
  return some ? "start" : "all";
}

/** Under the heading of an episode: that its events are not loaded, and the link to them. */
export function EpisodeGap({ what, load }: { what: "all" | "start"; load: () => void }) {
  return (
    <p className="session-gap" data-gap={what}>
      <Icon name="ellipsis" />
      <span>
        {t(what === "all" ? "session.gap.episode" : "session.gap.start")}{" "}
        <Control className="link" onClick={load}>
          {t("session.gap.load")}
        </Control>
      </span>
    </p>
  );
}

/** A row that stands before the event `before` of a list of events. */
export interface Break {
  before: number;
  row: ReactNode;
}

/** The events in the parts the breaks cut them into, each with the row that ends it. */
export function cut(
  events: readonly JournalEvent[],
  breaks: readonly Break[],
): { events: JournalEvent[]; row: ReactNode }[] {
  const parts: { events: JournalEvent[]; row: ReactNode }[] = [];
  let from = 0;
  for (const { before, row } of [...breaks].sort((a, b) => a.before - b.before)) {
    parts.push({ events: events.filter(({ id }) => id >= from && id < before), row });
    from = before;
  }
  return [...parts, { events: events.filter(({ id }) => id >= from), row: null }];
}
