import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useNarrow } from "../../state/narrow.ts";
import { taskName, useRecorded } from "../data/index.ts";
import { useFocus } from "../focus.ts";
import { selectEvent, selectTask, usePro } from "../state.ts";
import { Line, Rule } from "./Axis.tsx";
import {
  axisOf,
  drawn,
  eventIn,
  eventOf,
  hasSeconds,
  kept,
  rowsOf,
  timeAt,
  trackOf,
  xOf,
  type ClipKind,
  type Scale,
  type Timeline,
  type Who,
} from "./calc/index.ts";
import { watchHands } from "./hands.ts";
import { currentMoment, useTicks } from "./moment.ts";
import { awayOf, lanesOf } from "./picture.ts";
import { dragTo, makeRoom, pan, setWidth, useStage, zoom } from "./stage.ts";
import { Track } from "./Track.tsx";
import { tipOf, wordWidths } from "./words.ts";

const SECOND = 1000;

/** What the pointer is on: an event, and how many it stands for. */
function eventUnder(target: EventTarget | null, x: number, model: Timeline, scale: Scale) {
  if (!(target instanceof Element)) return null;
  const tick = target.closest<HTMLElement>("[data-event]");
  if (tick) {
    const event = eventOf(model, Number(tick.dataset.event));
    return event && { of: tick, event, count: Number(tick.dataset.count) };
  }
  const clip = target.closest<HTMLElement>("[data-from]");
  const track = trackOf(model, clip?.closest<HTMLElement>("[data-track]")?.dataset.track ?? "");
  if (!clip || !track) return null;
  const who = clip.closest<HTMLElement>("[data-who]")!.dataset.who as Who;
  const { kind, from } = clip.dataset;
  const at = timeAt(scale, x);
  const event = eventIn(track, { who, kind: kind as ClipKind, from: Number(from) }, at);
  return event && { of: clip, event, count: 1 };
}

/** The tracks of the tasks under their axis, with the line of the time that is shown. */
export function Tracks() {
  const model = useRecorded((recorded) => recorded.model);
  const reading = useRecorded((recorded) => recorded.reading);
  const at = usePro((pro) => pro.at);
  const stood = useStage((stage) => stage.scale);
  const narrow = useNarrow();
  const language = useLanguage();
  const { task: chosen } = useFocus();
  const box = useRef<HTMLDivElement>(null);
  const rule = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState({ top: 0, height: 0 });
  /** The track Tab goes to, null for the one that is marked. */
  const [reached, setReached] = useState<string | null>(null);
  const wants = useRef(false);

  const now = currentMoment();
  const scale = stood && kept(stood, now);
  const nowAt = scale ? xOf(scale, now) : -1;
  // The order and the heads do not hang on parts of a second: a picture that moves asks for them once.
  const moment = Math.ceil(now / SECOND) * SECOND;
  const rows = useMemo(
    () => rowsOf(model, { now: moment, at, chosen }),
    [model, moment, at, chosen],
  );
  const total = rows.reduce((sum, row) => sum + row.height, 0);
  // Off the screen only its time is read, and at an earlier time nobody works in the picture.
  const isSeen = scale !== null && nowAt >= 0 && nowAt <= scale.width;
  const isAtWork = rows.some(({ works }) => works);
  useTicks(isSeen ? scale.perPx : Infinity, scale !== null && hasSeconds(scale), isAtWork);

  useLayoutEffect(() => {
    const measure = () => {
      setWidth(rule.current!.clientWidth, narrow);
      const { scrollTop: top, clientHeight: height } = list.current!;
      setSeen((last) => (last.top === top && last.height === height ? last : { top, height }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(rule.current!);
    watch.observe(list.current!);
    return () => watch.disconnect();
  }, [narrow]);

  // The first event is seen from the first minute on: with each event and each step of the time.
  useLayoutEffect(makeRoom);

  useLayoutEffect(
    () =>
      watchHands(box.current!, () => rule.current!.offsetLeft, {
        pan: (dx, dy) => {
          if (dx !== 0) pan(dx);
          list.current!.scrollTop -= dy;
        },
        zoom: (factor, x) => zoom(factor, x),
        line: dragTo,
        lineAt: () => {
          const { scale: own } = useStage.getState();
          const moments = currentMoment();
          return own ? xOf(kept(own, moments), usePro.getState().at ?? moments) : 0;
        },
      }),
    [],
  );

  const known = (key: string | null) => rows.findIndex((row) => row.key === key);
  const own = Math.max(0, known(reached) >= 0 ? known(reached) : known(chosen));

  /** The keyboard goes to the track at `index`, which is scrolled to when it is not on screen. */
  const reach = (index: number) => {
    const row = rows[Math.min(Math.max(index, 0), rows.length - 1)];
    const element = list.current;
    if (!row || !element) return;
    const { scrollTop, clientHeight } = element;
    if (row.top < scrollTop) element.scrollTop = row.top;
    else if (row.top + row.height > scrollTop + clientHeight)
      element.scrollTop = row.top + row.height - clientHeight;
    wants.current = true;
    setReached(row.key);
  };
  useLayoutEffect(() => {
    if (!wants.current) return;
    wants.current = false;
    list.current!.querySelector<HTMLElement>('[data-track][tabindex="0"]')?.focus();
  });

  const keys = (event: KeyboardEvent) => {
    const { key, target } = event;
    const track = target instanceof Element ? target.closest<HTMLElement>("[data-track]") : null;
    if (key === "ArrowDown") reach(track ? own + 1 : own);
    else if (key === "ArrowUp") reach(track ? own - 1 : own);
    else if (key === "Enter" && track) selectTask(track.dataset.track!);
    else return;
    event.preventDefault();
  };

  /** The track with the focus stays on the page wherever its place goes. */
  const hold = ({ target }: FocusEvent) => {
    const track = target.closest<HTMLElement>("[data-track]");
    if (track) setReached(track.dataset.track!);
  };

  const under = (event: MouseEvent | PointerEvent) =>
    scale &&
    eventUnder(
      event.target,
      event.clientX - rule.current!.getBoundingClientRect().left,
      model,
      scale,
    );
  const click = (event: MouseEvent) => {
    const { target } = event;
    const track = target instanceof Element && target.closest<HTMLElement>("[data-track]");
    if (!track) return;
    const found = under(event);
    if (found) selectEvent(found.event.id);
    else selectTask(track.dataset.track!);
  };
  /** The words are made for the one clip the pointer comes to. */
  const say = (event: PointerEvent) => {
    const found = under(event);
    if (found) found.of.dataset.tip = tipOf(found.event, found.count, currentMoment());
  };
  const look = useCallback(() => {
    const { scrollTop: top, clientHeight: height } = list.current!;
    setSeen({ top, height });
  }, []);

  const bottom = seen.top + seen.height;
  const words = useMemo(wordWidths, [language]);
  const axis = scale && axisOf(scale, { now, at, language });
  const pictures = scale
    ? new Map(
        drawn(rows, scale, { now, at, top: seen.top, bottom, words }).map((one) => [one.key, one]),
      )
    : null;
  const away = scale ? awayOf(scale) : 0;
  const place = {
    "--timeline-left": `${away.toFixed(3)}px`,
    "--timeline-now": `${(away + Math.max(0, nowAt)).toFixed(3)}px`,
  } as CSSProperties;

  return (
    <div
      ref={box}
      className="timeline-tracks"
      style={place}
      onKeyDown={keys}
      onFocus={hold}
      onClick={click}
      onPointerOver={say}
      onPointerMove={say}
    >
      <div className="timeline-ahead" />
      <div className="timeline-corner">
        {reading && <i className="ui-turning" role="img" aria-label={t("parts.loading")} />}
        {axis?.day}
      </div>
      <Rule ref={rule} axis={axis} away={away} />
      <div
        ref={list}
        className="timeline-list"
        role="grid"
        aria-label={t("timeline.tracks")}
        aria-rowcount={rows.length}
        data-scrolls=""
        onScroll={look}
      >
        <div role="rowgroup" className="timeline-all" style={{ height: total }}>
          {rows.map((row, index) => {
            const picture = pictures?.get(row.key);
            // The one the keyboard goes to stays, else the focus would be lost with it.
            if (!picture && index !== own) return null;
            return (
              <Track
                key={row.key}
                row={row}
                name={taskName(model, row.key)}
                lanes={picture && scale ? lanesOf(row, picture, scale, now) : []}
                at={at}
                place={index + 1}
                reached={index === own}
                language={language}
              />
            );
          })}
        </div>
      </div>
      {rows.length === 0 && <p className="timeline-empty">{t("timeline.empty")}</p>}
      {scale && axis && (
        <div className="timeline-over">
          <Line
            axis={axis}
            width={scale.width}
            now={now}
            at={at}
            first={model.events[0]?.at ?? now}
          />
        </div>
      )}
    </div>
  );
}
