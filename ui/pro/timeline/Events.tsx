import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { AgentMark, Button, Counts, Cut, VirtualList, names } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { whyNot } from "../../state/problem.ts";
import { usePlace } from "../../state/view.ts";
import type { AppEvent } from "../../../shared/app.ts";
import type { Language } from "../../../shared/l10n.ts";
import { readAgain, readBack, useRecorded } from "../data/index.ts";
import { selectEvent, showAt, usePro } from "../state.ts";
import {
  dayStart,
  dayText,
  eventNear,
  listOf,
  rowAt,
  rowOf,
  timeText,
  type EventList,
  type Who,
} from "./calc/index.ts";
import { currentMoment } from "./moment.ts";
import { useStage } from "./stage.ts";
import { eventWord, failureOf, isCode, isUntold, textOf, whoWord } from "./words.ts";

/** The height of a row in the drafts. */
const ROW_PX = 26;

/** Why an event brought nothing, or that nobody told how its check ended. */
function outcomeOf(event: AppEvent): string | null {
  if (isUntold(event)) return t("pro.check.untold");
  const failure = failureOf(event);
  return failure && t(failure === "denied" ? "timeline.denied" : "timeline.wentWrong");
}

/** What an event came to: the lines it changed, how its checks went, or why it brought nothing. */
function numbersOf(event: AppEvent) {
  const { lines, tests } = event;
  if (lines) return <Counts {...lines} />;
  const end = outcomeOf(event);
  if (!tests) return end;
  const failed = tests.total - tests.passed;
  const passed = t("timeline.passed", { count: tests.passed });
  // The number of the tests that failed says that the check did.
  const counts = failed > 0 ? [t("timeline.failed", { count: failed }), passed] : [passed];
  return [...counts, ...(end && (failed === 0 || isUntold(event)) ? [end] : [])].join(", ");
}

interface EventRowProps {
  event: AppEvent;
  who: Who;
  /** Its words are in it. */
  language: Language;
}

/** One event: when, who, what kind, its text and its numbers. */
const EventRow = memo(function EventRow({ event, who }: EventRowProps) {
  const agent = who === "person" || who === "other" ? null : who;
  return (
    <div className={names("timeline-event", event.kind === "wait" && "timeline-event-waits")}>
      <time>{timeText(event.at)}</time>
      {agent ? <AgentMark agent={agent} /> : <span className="ui-unseen">{whoWord(who)}</span>}
      <Cut className="timeline-event-kind">{eventWord(event)}</Cut>
      <Cut className={isCode(event) ? "timeline-event-code" : undefined}>{textOf(event)}</Cut>
      <em>{numbersOf(event)}</em>
    </div>
  );
});

/** Below the oldest event: older ones come while this is in sight, and at last the record begins. */
function End({ from, text }: { from: number | null; text: string }) {
  const problem = useRecorded((recorded) => recorded.problem);
  useEffect(() => {
    if (from !== null) readBack(from - 1);
  }, [from]);
  if (from !== null && problem)
    return (
      <div className="timeline-events-end">
        <Cut>{whyNot(problem)}</Cut>
        <Button kind="quiet" size="small" onClick={readAgain}>
          {t("parts.again")}
        </Button>
      </div>
    );
  return (
    <div className="timeline-events-end">
      {from !== null && <i className="ui-turning" />}
      {from !== null ? t("parts.loading") : text}
    </div>
  );
}

/**
 * Keeps the list where it is while others come above, and brings the row at the line of time into
 * sight when the line went somewhere else.
 */
function useSteady(list: EventList, at: number | null, marked: number, filter: string) {
  const box = useRef<HTMLDivElement>(null);
  const before = useRef({ list, at, filter });
  const show = useRef(at !== null);
  useLayoutEffect(() => {
    const scroller = box.current!.querySelector<HTMLElement>(".ui-virtual")!;
    const last = before.current;
    before.current = { list, at, filter };
    const top = scroller.scrollTop;
    if (last.list !== list && last.filter === filter && top > 0) {
      const event = eventNear(last.list, Math.ceil(top / ROW_PX), 1);
      const moved = event
        ? rowOf(list, event.at, event.id) - rowOf(last.list, event.at, event.id)
        : 0;
      if (moved !== 0) scroller.scrollTop = top + moved * ROW_PX;
    }
    if (!show.current && last.at === at && last.filter === filter) return;
    show.current = false;
    const row = Math.max(marked, 0) * ROW_PX;
    const { scrollTop, clientHeight } = scroller;
    if (row >= scrollTop && row + ROW_PX <= scrollTop + clientHeight) return;
    scroller.scrollTop = at === null ? 0 : row - (clientHeight - ROW_PX) / 2;
  });
  return box;
}

/** Every recorded event, the newest first. The row at the line of time is marked. */
export function Events() {
  const model = useRecorded((recorded) => recorded.model);
  const from = useRecorded((recorded) => recorded.from);
  const at = usePro((pro) => pro.at);
  const selected = usePro((pro) => (pro.selected?.kind === "event" ? pro.selected.id : null));
  const who = useStage((stage) => stage.who);
  const kind = useStage((stage) => stage.kind);
  const language = useLanguage();
  const [place, keepPlace] = usePlace("timeline.events");
  const now = currentMoment();
  const today = dayStart(now);
  const list = useMemo(
    () => listOf(model, { who: who && new Set([who]), kinds: kind && new Set([kind]) }, today),
    [model, who, kind, today],
  );
  const marked = rowOf(list, at, selected);
  const box = useSteady(list, at, marked, `${who} ${kind}`);
  const rowKey = useCallback((index: number) => rowAt(list, index)?.key ?? "end", [list]);

  const row = (index: number) => {
    const one = rowAt(list, index);
    if (one?.type === "event")
      return <EventRow event={one.event} who={one.who} language={language} />;
    if (one)
      return <div className="timeline-events-day">{dayText(one.day.start, language, now)}</div>;
    const text =
      list.length > 0 ? "timeline.begins" : who || kind ? "timeline.none" : "timeline.empty";
    return <End from={from} text={t(text)} />;
  };
  /** The line goes to the event, and the event is selected. */
  const choose = (index: number) => {
    const down = index >= marked ? 1 : -1;
    const event = eventNear(list, index, down) ?? eventNear(list, index, down === 1 ? -1 : 1);
    if (!event) return;
    showAt(event.at);
    selectEvent(event.id);
  };
  return (
    <div ref={box} className="timeline-events">
      <VirtualList
        label={t("timeline.events")}
        count={list.length + 1}
        height={ROW_PX}
        row={row}
        rowKey={rowKey}
        active={marked < 0 ? null : marked}
        // At the first row the arrow says this row again, and the line does not go back to it.
        onActive={(index) => index !== marked && choose(index)}
        onOpen={(index) => index < list.length && choose(index)}
        place={place?.y}
        onPlace={(y) => keepPlace({ x: 0, y })}
      />
    </div>
  );
}
