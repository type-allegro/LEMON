// The timeline in a window narrower than 720 (docs/design/canvas-timeline/SPEC.md chapter 12): the time
// runs downwards and the features are columns. The line of now lies across, and right below it, between
// what was done and what is expected, stand the requests (Strip.tsx). At an earlier moment the line
// stands there, with what the workbench says of it in the place of the requests (SPEC.md 8.7).
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { names } from "../../base/names.ts";
import { Cut } from "../../base/Tooltip.tsx";
import { agentName } from "../../kit/AgentMark.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useSize } from "../../lite/work.ts";
import { rowsByFeature, type Clips } from "../../scene/clips.ts";
import type { Scene } from "../../scene/types.ts";
import { useClips, usePastScene, useScene } from "../../scene/use.ts";
import type { Place } from "../../state/far.ts";
import { useView } from "../../state/view.ts";
import { Where } from "../../where/index.ts";
import { placesOf, type Group } from "../board/pieces.ts";
import { showAt, useKnown, type Known } from "../board/times.ts";
import { isShown, useGroups } from "../board/useGroups.ts";
import { clock } from "../board/words.ts";
import { useTimeline } from "../state.ts";
import {
  between,
  columnsIn,
  leftOf,
  placedIn,
  ticksIn,
  untilOf,
  type Course,
  type Placed,
} from "./lay.ts";
import { Piece } from "./Piece.tsx";
import { Strip } from "./Strip.tsx";
import "./narrow.css";

/** The heads of the columns are so high, the time of the beginning has so much room below them, and the
    line is so thick (narrow.css). */
const HEADS = 46;
/** Two names in the heads stay so far apart, so that they do not read as one. */
const HEAD_APART = 10;
const LEAD = 10;
const LINE = 2;
/** The line stands so far below the top when the view opens. */
const FROM_TOP = 0.38;

export function Narrow() {
  useLanguage();
  const known = useKnown();
  const scene = useScene("events");
  const clips = useClips();
  const project = useView((view) => view.project);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const size = useSize(box);
  return (
    <main
      ref={setBox}
      className="tl-n"
      data-region=""
      tabIndex={-1}
      aria-label={t("time.tab.time")}
    >
      {known && scene && clips && box && size && (
        // Another project begins at its own line.
        <Time key={project} {...{ known, scene, clips, box }} {...size} />
      )}
    </main>
  );
}

interface TimeProps {
  known: Known;
  scene: Scene;
  clips: Clips;
  box: HTMLElement;
  width: number;
  height: number;
}

function Time({ known, scene, clips, box, width, height }: TimeProps) {
  const at = useTimeline((chosen) => chosen.at);
  const { now, start, heard, isAway } = known;
  const isPast = at !== null;
  const course: Course = { start: Math.min(start, at ?? start), line: at ?? now, heard, isPast };
  const { line } = course;

  const groups = useColumns(scene, clips, isPast, isAway);
  const heads = useHeads(groups, scene, at);
  const { plan, end } = scene;
  // When every step is done the line of now is the end of the plan.
  const ends = !isPast && !isAway && plan && end?.estimate && end.at !== null ? end.at : null;

  const columns = columnsIn(width, groups.length);
  const isWide = columns.width > width;
  const above = Math.round(between(course.start, line));
  const until = untilOf(groups, course, end?.at ?? null);
  const below = isAway && !isPast ? 0 : Math.round(between(line, until));
  useLine(box, above, height, at);

  return (
    <>
      <header className="tl-n-heads" style={{ width: columns.width }}>
        <i className="tl-n-corner" />
        {heads.map((head, i) => (
          <b
            key={head.id}
            style={{ left: leftOf(columns, i), maxWidth: columns.pitch - HEAD_APART }}
          >
            <Cut>{head.name}</Cut>
            <Under {...head} />
          </b>
        ))}
      </header>
      <div
        className="tl-n-body"
        style={{
          width: columns.width,
          // There is enough below the line for it to stand where it does, and the window is full.
          minHeight: Math.max(height - HEADS, LEAD + above + Math.ceil(height * (1 - FROM_TOP))),
          gridTemplateRows: `${above}px ${LINE}px auto minmax(${below}px, 1fr)`,
        }}
      >
        <div className="tl-n-was">
          {isWide && <i className="tl-n-gutter" />}
          <Ticks from={course.start} to={Math.min(line, heard)} zero={course.start} line={line} />
          {isAway && !isPast && <Silent from={between(course.start, heard)} heard={heard} />}
        </div>
        <div className={names("tl-n-next", !isPast && "tl-n-ground")}>
          {isWide && <i className="tl-n-gutter" />}
          {(isPast || !isAway) && <Ticks from={line} to={until} zero={line} line={line} />}
        </div>
        {groups.map((group, i) => (
          <Column
            key={group.id}
            {...{ group, course }}
            name={heads[i]!.name}
            left={leftOf(columns, i)}
            wide={columns.wide}
          />
        ))}
        <div
          className="tl-n-line"
          role="separator"
          aria-label={[t("board.line"), clock(line)].join(", ")}
        >
          <span>{clock(line)}</span>
        </div>
        <div className="tl-n-strip" style={{ width }}>
          <Strip at={at} isEmpty={groups.length === 0} />
        </div>
        {(ends !== null || isPast) && (
          <div className="tl-n-marks">
            {isPast ? (
              <button
                type="button"
                className="tl-n-now"
                style={{ top: between(line, now) }}
                onClick={() => showAt(known, now)}
              >
                <span>{t("board.now", { time: clock(now) })}</span>
              </button>
            ) : (
              ends !== null && (
                <div className="tl-n-done" style={{ top: between(line, ends) }}>
                  <span>
                    <Cut>{t("board.done", { plan: plan!.title })}</Cut> {clock(ends)}
                  </span>
                </div>
              )
            )}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * What has a column: each feature, also one with nothing in it. Work on no step of the plan has none
 * beside them, as in the reference: it would take room from all of them. Without features each
 * conversation has its own.
 */
function useColumns(
  scene: Scene,
  clips: Clips,
  isPast: boolean,
  isAway: boolean,
): readonly Group[] {
  const { features } = scene;
  const rows = useMemo(
    () => rowsByFeature(clips, scene),
    // The rows are made of the features alone, and the rest of the scene is another one each second.
    [clips, features],
  );
  const groups = useGroups(rows, scene);
  return useMemo(
    () =>
      groups.flatMap((group): Group[] => {
        const isFeature = group.call === null && group.id !== "";
        const isOfPlan = group.lanes.some(({ pieces }) => pieces.some(({ step }) => step !== null));
        if (!isFeature && !isOfPlan && features.length > 0) return [];
        const lanes = group.lanes.flatMap(({ id, pieces }) => {
          // What a dropped step would have taken has no room here (SPEC.md chapter 12).
          const own = pieces.filter(
            (piece) => piece.look !== "dropped" && isShown(piece, isPast, isAway),
          );
          return own.length > 0 ? [{ id, pieces: own }] : [];
        });
        return lanes.length > 0 || isFeature ? [{ ...group, lanes }] : [];
      }),
    [groups, features.length, isPast, isAway],
  );
}

interface Head {
  id: string;
  name: string;
  below: string | null;
  /** It is a word and not a number. */
  isWords: boolean;
  /** The paired computers its conversations are on (docs/canvas-timeline.md section 15.2). */
  places: readonly Place[];
}

function Under({ below, isWords, places }: Head) {
  const said = below !== null && (
    <Cut className={names("tl-n-under", isWords && "tl-n-words")}>{below}</Cut>
  );
  if (places.length === 0) return said;
  return (
    <span className="tl-n-on">
      {said}
      {places.map((place) => (
        <Where key={place.computer} place={place} />
      ))}
    </span>
  );
}

/** What stands above the columns: a feature with its percentage then or now, or whose conversation it is. */
function useHeads(groups: readonly Group[], scene: Scene, at: number | null): readonly Head[] {
  const past = usePastScene(at, (then) =>
    then ? Object.fromEntries(then.features.map(({ id, percent }) => [id, percent])) : null,
  );
  return groups.map(({ id, call, lanes }) => {
    const places = placesOf(lanes, scene.calls);
    if (call !== null) {
      const own = scene.calls.find((one) => one.id === call);
      const below = own ? agentName(own.agent) : null;
      return { id, name: own?.title ?? "", below, isWords: true, places };
    }
    const feature = scene.features.find((one) => one.id === id);
    const percent = at === null ? (feature?.percent ?? null) : (past?.[id] ?? null);
    const below = percent === null ? null : `${Math.round(percent)}%`;
    return { id, name: feature?.name ?? "", below, isWords: false, places };
  });
}

/**
 * Scrolls the line to its place when the view opens and when another moment is shown. While the time
 * goes on the line keeps its place on the screen, and the buttons below it do too, unless the person
 * reads what is far from it.
 */
function useLine(box: HTMLElement, above: number, height: number, at: number | null): void {
  const last = useRef<{ at: number | null; above: number } | null>(null);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { at, above };
    if (before === null || before.at !== at) {
      box.scrollTop = HEADS + LEAD + above - height * FROM_TOP;
      return;
    }
    const place = HEADS + LEAD + before.above - box.scrollTop;
    if (place >= HEADS && place <= height) box.scrollTop += above - before.above;
  }, [box, above, height, at]);
}

/** The times of the scale from top to bottom, each with a line across. */
const Ticks = memo(function Ticks({
  from,
  to,
  zero,
  line,
}: Record<"from" | "to" | "zero" | "line", number>) {
  useLanguage();
  return ticksIn(from, to, line).map((time) => (
    <div key={time} className="tl-n-tick" style={{ top: between(zero, time) }} aria-hidden="true">
      <span>{clock(time)}</span>
    </div>
  ));
});

/** Nothing is known since the host went away. */
const Silent = ({ from, heard }: { from: number; heard: number }) => (
  <div className="tl-n-silent" style={{ top: from }}>
    <em>{t("board.silent", { time: clock(heard) })}</em>
  </div>
);

interface ColumnProps {
  group: Group;
  course: Course;
  name: string;
  left: number;
  wide: number;
}

/** The pieces of a column, above the line and below it. They follow each other for the keys. */
function Column({ group, course, name, left, wide }: ColumnProps) {
  const { above, below } = placedIn(group.lanes, { left, wide }, course);
  const draw = (placed: Placed) => (
    <Piece key={placed.piece.id} {...placed} now={placed.piece.to === null ? course.heard : 0} />
  );
  return (
    <div className="tl-n-column" role="group" aria-label={name} data-group={group.id}>
      <div className="tl-n-was">{above.map(draw)}</div>
      <div className="tl-n-next">{below.map(draw)}</div>
    </div>
  );
}
