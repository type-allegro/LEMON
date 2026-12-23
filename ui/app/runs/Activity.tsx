import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useApp } from "../context";
import { useHostName } from "../hosts/name";
import { describeEvent, incomplete, labelEvents } from "./events";
import { formatClock, formatTime, hostHasRuns, needHost, noRuns } from "./model";
import { Unavailable } from "./Parts";
import { useRuns, useRunsStore } from "./hooks";

/** Bottom panel: the selected run's events in sequence order, one line each. */
export function Activity() {
  const store = useRunsStore();
  const ready = useApp((s) => s.connection.status === "ready");
  const runsOk = useApp((s) => hostHasRuns(s));
  const hostLabel = useHostName().label;
  const selected = useRuns((s) => s.selected);
  const log = useRuns((s) => (s.selected ? s.logs[s.selected] : undefined));
  const session = useRuns((s) => (s.selected ? s.sessions[s.selected] : undefined));
  const [opened, setOpened] = useState<string | null>(null);
  const scroller = useRef<HTMLOListElement>(null);
  const highest = log?.last ?? 0;

  // Opening the panel for a run reads what the user has seen before, then marks the rest.
  useEffect(() => {
    let live = true;
    setOpened(null);
    if (selected)
      void store
        .getState()
        .openActivity(selected)
        .then(() => live && setOpened(selected));
    return () => {
      live = false;
    };
  }, [store, selected]);

  // Only after that, what is on screen counts as seen.
  useEffect(() => {
    if (selected && opened === selected && highest > 0)
      void store.getState().reportSeen(selected, highest);
  }, [store, selected, opened, highest]);

  useLayoutEffect(() => {
    const list = scroller.current;
    if (list && list.scrollHeight - list.scrollTop - list.clientHeight < 48)
      list.scrollTop = list.scrollHeight;
  }, [highest]);

  if (!ready) return <Unavailable why={needHost} />;
  if (!runsOk) return <Unavailable why={noRuns} />;
  if (!selected)
    return <p className="empty-note">Select a run in Sessions to follow its events.</p>;
  if (!log) return <p className="empty-note">Loading the events.</p>;

  return (
    <div className="runs-activity">
      {incomplete(log) && (
        <p className="runs-outcome runs-warn" role="status">
          Run history on {hostLabel} is incomplete.
        </p>
      )}
      {!log.events.length ? (
        <p className="empty-note">The host reported no events for this run.</p>
      ) : (
        <ol ref={scroller} className="runs-events" aria-label="Run events">
          {labelEvents(
            log.events,
            opened === selected && session ? session.mark : 0,
            session?.upTo ?? null,
          ).map(({ event: e, away }) => {
            const text = describeEvent(e.event);
            return (
              <li
                key={e.seq}
                className="runs-event"
                aria-label={`Event ${e.seq}, ${formatClock(e.at)}, ${text}${away ? ", while you were away" : ""}`}
              >
                <span className="mono runs-seq">{e.seq}</span>
                <time
                  className="mono"
                  dateTime={new Date(e.at).toISOString()}
                  title={formatTime(e.at)}
                >
                  {formatClock(e.at)}
                </time>
                <span className="mono clip runs-kind" title={e.event.kind}>
                  {e.event.kind}
                </span>
                <span className="clip" title={text}>
                  {text}
                </span>
                {away && <span className="runs-tag runs-tag-warn">While you were away</span>}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
