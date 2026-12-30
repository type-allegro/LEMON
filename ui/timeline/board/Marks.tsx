// The three rows below the time board (docs/canvas-timeline.md section 6, SPEC.md 8.2): when files were
// saved, when checks ran and what was decided. They stand under the clips of the board and on its scale.
import { memo, useCallback, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { AppEvent } from "../../../shared/app.ts";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { KitIcon } from "../../kit/KitIcon.tsx";
import { t, tc } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useLedger } from "../../pro/data/asked.ts";
import { nameFrom } from "../../pro/data/names.ts";
import type { SceneMarks } from "../../scene/clips.ts";
import { useClips } from "../../scene/use.ts";
import { useFar, type Place } from "../../state/far.ts";
import { whereIs } from "../../state/keyed.ts";
import { isAway as isPlaceAway, whereText } from "../../where/index.ts";
import { scale as scaleOf } from "../scale.ts";
import { useTimeline } from "../state.ts";
import { columnsIn, columnsOf, partOf, stepped, timeFor, type Column } from "./columns.ts";
import { LEFT, RIGHT } from "./laid.ts";
import { Ground } from "./Ruler.tsx";
import { MINUTE } from "./seen.ts";
import { binned, decisionOf, timeOf } from "./things.ts";
import { showAt, useKnown, useOrigin, useStand, useTimes, type Known } from "./times.ts";
import { useHands } from "./useHands.ts";
import { placeOf, useTurns } from "./useTurns.ts";
import { checkWord, clock } from "./words.ts";
import "./board.css";

/** From one row to the next. */
const ROW = 30;
/** Marks that stand nearer than this are one: they would lie on each other. */
const NEAR = { saved: 2, checked: 5, decided: 5 };
/** What stays free between the words of a decision and the next one, or the right edge. */
const APART = 22;
const EDGE = 10;
const LEAST_WORDS = 12;

export function Marks() {
  const known = useKnown();
  const clips = useClips();
  const x = useStand((stand) => stand.x);
  const width = useStand((stand) => stand.width);
  const [box, setBox] = useState<HTMLElement | null>(null);
  useLanguage();
  useHands(box, known);
  const labels = [t("board.saves"), t("board.checks"), t("board.decisions")];
  return (
    <div className="tl-marks" ref={setBox}>
      {labels.map((label, i) => (
        <span key={i} className="tl-marks-label" style={{ left: LEFT, top: i * ROW }}>
          {label}
        </span>
      ))}
      {labels.map((_, i) => (
        <i
          key={i}
          className="tl-marks-rule"
          style={{ left: LEFT, right: RIGHT, top: i * ROW - 3 }}
        />
      ))}
      {known && clips && x !== null && <Drawn {...{ known, marks: clips.marks, x, width }} />}
    </div>
  );
}

function Drawn({
  known,
  marks,
  x,
  width,
}: {
  known: Known;
  marks: SceneMarks;
  x: number;
  width: number;
}) {
  const { at, line, now, heard, isAway, seen } = useTimes(known);
  const scale = scaleOf(x, width, seen.from, seen.to);
  const perMs = scale.perMinute / MINUTE;
  const { origin, shift } = useOrigin(seen, perMs, width);
  const moves = useStand((stand) => stand.moves);
  const decisions = useLedger().data?.decisions;
  const open = useTimeline((chosen) => chosen.decision);
  const placeIn = usePlaces();

  // Marks stand by the time they are of, so they are put together by it too and not by their place.
  const near = stepped(MINUTE / scale.perMinute);
  const all = useMemo(() => {
    const own = [
      ...binned(marks.saved, NEAR.saved * near).map((event) => ({ event, isSave: true })),
      ...binned(marks.checked, NEAR.checked * near).map((event) => ({ event, isSave: false })),
    ];
    return columnsOf(own, ({ event }) => ({ from: timeOf(event)!, to: timeOf(event)! }));
  }, [marks, near]);
  const allDecided = useMemo(() => binned(marks.decided, NEAR.decided * near), [marks, near]);
  const until = Math.min(seen.to, at === null && isAway ? heard : line);
  const drawn = useTurns(columnsIn(all, seen.from, until), perMs);
  const within = (events: readonly AppEvent[]) => {
    const first = events.findIndex((event) => timeOf(event)! >= seen.from);
    if (first < 0) return [];
    const last = events.findLastIndex((event) => timeOf(event)! <= until);
    return events.slice(first, last + 1);
  };
  const leftOf = (event: AppEvent) => (timeOf(event)! - origin) * perMs;
  const decided = within(allDecided);
  const isIn = line >= seen.from && line <= seen.to;
  return (
    <>
      <Ground scale={scale} top={-3} ahead={at === null ? now : null} />
      <div
        className={names("tl-shown", moves && "tl-shown-moves")}
        style={{ left: x, width }}
        onClick={(event) => press(event.target, known)}
      >
        <div className="tl-ground" style={{ transform: `translateX(${shift}px)` }}>
          {drawn.map(({ column, perMs: own }) => (
            <div
              key={column.key}
              className="tl-column"
              style={placeOf({ column, perMs: own }, origin, perMs)}
            >
              <Row
                column={column}
                placeIn={placeIn}
                // While the board is moved the next ones stand there already, but never one that is to come.
                from={!moves && column.from < seen.from ? seen.from : null}
                until={timeFor(column, moves && until === seen.to ? column.until : until)}
              />
            </div>
          ))}
          {decided.map((event, i) => {
            const own = leftOf(event);
            const next = decided[i + 1];
            const room = next ? leftOf(next) - own - APART : width - (own + shift) - EDGE;
            const id = decisionOf(event, decisions);
            return (
              <Choice
                key={event.id}
                event={event}
                id={id}
                place={placeIn(event)}
                left={own}
                room={Math.max(LEAST_WORDS, Math.round(room))}
                isOpen={id !== null && open === id}
              />
            );
          })}
        </div>
      </div>
      {at !== null && now >= seen.from && now <= seen.to && (
        <i className="tl-marks-real" style={{ left: scale.at(now) }} aria-hidden="true" />
      )}
      {isIn && (
        <i className="tl-marks-line" style={{ left: scale.at(line) - 1 }} aria-hidden="true" />
      )}
    </>
  );
}

type PlaceIn = (event: AppEvent) => Place | null;

/** On which paired computer an event is. It is another function once one of them goes or comes back. */
function usePlaces(): PlaceIn {
  const now = useFar(({ projects }) =>
    projects.map(({ place: { computer, name, away } }) => [computer, name, away].join(" ")).join(),
  );
  return useCallback((event: AppEvent) => whereIs(event.id), [now]);
}

/** The saves and the checks of one stretch of time (columns.ts). */
const Row = memo(function Row({
  column,
  placeIn,
  from,
  until,
}: {
  column: Column<{ event: AppEvent; isSave: boolean }>;
  placeIn: PlaceIn;
  from: number | null;
  until: number;
}) {
  return (
    <>
      {column.items.map(({ event, isSave }) => {
        const time = timeOf(event)!;
        if (time > until || (from !== null && time < from)) return null;
        const left = partOf(time - column.from);
        const place = placeIn(event);
        return isSave ? (
          <Save key={event.id} event={event} place={place} left={`calc(${left} - 3px)`} />
        ) : (
          <Check key={event.id} event={event} place={place} left={`calc(${left} - 7px)`} />
        );
      })}
    </>
  );
});

/** Presses are taken by the row: the marks move with the time and are many. */
function press(target: EventTarget, known: Known): void {
  const mark = target instanceof Element ? target.closest<HTMLElement>("[data-mark]") : null;
  if (!mark) return;
  const { mark: kind, at = "", file, decision } = mark.dataset;
  const { set, decision: open } = useTimeline.getState();
  if (kind === "decision" && decision) {
    set({ decision: open === decision ? null : decision });
    return;
  }
  showAt(known, Number(at));
  if (kind === "save" && file) set({ file, tree: "files" });
}

const wordsAt = (event: AppEvent, words: string, place: Place | null) =>
  [`${clock(timeOf(event)!)} ${words}`, ...(place ? [whereText(place)] : [])].join(", ");

interface MarkProps {
  kind: "save" | "check" | "decision";
  event: AppEvent;
  /** Its paired computer. While that is away the mark cannot be pressed (section 15.2). */
  place: Place | null;
  words: string;
  className: string;
  style: CSSProperties;
  children?: ReactNode;
  /** Of a decision: its ID in the ledger, and whether it is open. */
  id?: string | null;
  isOpen?: boolean;
}

function Mark({ kind, event, place, words, className, style, children, id, isOpen }: MarkProps) {
  const said = { style, "aria-label": words, ...tip(words) };
  if (isPlaceAway(place))
    return (
      <span className={`${className} tl-mark-mute`} role="img" {...said}>
        {children}
      </span>
    );
  return (
    <button
      type="button"
      className={className}
      {...said}
      // There are too many saves to reach each with the keys.
      tabIndex={kind === "save" ? -1 : undefined}
      data-mark={kind}
      data-at={timeOf(event)!}
      data-file={kind === "save" ? event.files[0] : undefined}
      data-decision={id ?? undefined}
      aria-pressed={id ? isOpen : undefined}
    >
      {children}
    </button>
  );
}

/** They are the same for each check, so nothing has to be compared. */
const PASSED = <KitIcon name="check" size={10} weight={3} />;
const FAILED = <KitIcon name="x" size={10} weight={3} />;

interface Marked {
  event: AppEvent;
  place: Place | null;
}

const Save = memo(function Save({ event, place, left }: Marked & { left: string }) {
  useLanguage();
  const words = wordsAt(event, event.files.join(", "), place);
  return (
    <Mark kind="save" className="tl-save" style={{ left, top: 6 }} {...{ event, place, words }} />
  );
});

const Check = memo(function Check({ event, place, left }: Marked & { left: string }) {
  useLanguage();
  const { ok } = event;
  return (
    <Mark
      kind="check"
      className={names("tl-ran", ok === false && "tl-ran-failed")}
      style={{ left, top: ROW + 5 }}
      words={wordsAt(event, checkWord(event), place)}
      {...{ event, place }}
    >
      {ok !== null && (ok ? PASSED : FAILED)}
    </Mark>
  );
});

const Choice = memo(function Choice({
  event,
  place,
  id,
  left,
  room,
  isOpen,
}: Marked & {
  id: string | null;
  left: number;
  room: number;
  isOpen: boolean;
}) {
  useLanguage();
  const text = nameFrom(tc(event.text));
  return (
    <Mark
      kind="decision"
      className="tl-choice"
      style={{ left, top: 2 * ROW + 1, maxWidth: room }}
      words={wordsAt(event, text, place)}
      {...{ event, place, id, isOpen }}
    >
      <i />
      <span>{text}</span>
    </Mark>
  );
});
