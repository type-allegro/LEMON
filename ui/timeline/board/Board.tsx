// The time board (docs/canvas-timeline.md section 6, SPEC.md 8.2): the ruler, the rows with their
// clips, what is expected right of now, and the line of the moment that is shown. It takes the height
// that is left to it and measures it. What it draws comes from ui/scene, and what the person chose from
// state.ts.
import {
  useLayoutEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { agentName } from "../../kit/AgentMark.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useSize } from "../../lite/work.ts";
import { rowsByAgent, rowsByFeature, type Clips, type RowGroup } from "../../scene/clips.ts";
import type { Scene } from "../../scene/types.ts";
import { useClips, useFileRows, usePastScene, useScene } from "../../scene/use.ts";
import type { Place } from "../../state/far.ts";
import { Where, whereText } from "../../where/index.ts";
import { scale as scaleOf, type Scale } from "../scale.ts";
import { useTimeline } from "../state.ts";
import { ABOVE, laidOut, laneTop, LEFT, RIGHT, RULER } from "./laid.ts";
import { Column, type Standing } from "./Column.tsx";
import { columnsIn, columnsOf, timeFor } from "./columns.ts";
import { doesOf, placesOf, within, type Group, type Piece } from "./pieces.ts";
import { Ground, Ruler } from "./Ruler.tsx";
import { MINUTE } from "./seen.ts";
import { besideOf } from "./things.ts";
import { showAt, useKept, useKnown, useOrigin, useStand, useTimes, type Known } from "./times.ts";
import { placeOf, useTurns } from "./useTurns.ts";
import { isShown, useGroups } from "./useGroups.ts";
import { useHands } from "./useHands.ts";
import { clock, doesWord } from "./words.ts";
import "./board.css";

/** Where what is seen on the board stands, in px from its upper left corner. */
export interface Placed {
  scale: Scale;
  /** The upper edge of the rows, and how high each of them is. */
  top: number;
  row: number;
  /** Each piece that is seen with the upper edge of its row in the box of the rows. */
  pieces: readonly { piece: Piece; top: number }[];
  /** The box of the rows, which can scroll. Null before it was drawn. */
  rows: HTMLElement | null;
}

export interface BoardProps {
  /** The line of the moment begins so many px above the ruler: the wide view has its head there. */
  rise?: number;
  /** What a view draws over the board where the pieces stand. */
  children?: (placed: Placed) => ReactNode;
}

export function Board({ rise = 0, children }: BoardProps) {
  const isByFile = useTimeline((chosen) => chosen.group === "file");
  const known = useKnown();
  const scene = useScene("events");
  const clips = useClips();
  useLanguage();
  useKept(known);
  if (!known || !scene || !clips) return <div className="tl-board" />;
  const Rows = isByFile ? ByFile : BySteps;
  return <Rows {...{ rise, known, scene, clips, children }} />;
}

interface Given {
  rise: number;
  children: BoardProps["children"];
  known: Known;
  scene: Scene;
  clips: Clips;
}

function BySteps({ scene, clips, ...given }: Given) {
  const byAgent = useTimeline((chosen) => chosen.group === "agent");
  const { features } = scene;
  const rows = useMemo(
    () => (byAgent ? rowsByAgent(clips) : rowsByFeature(clips, scene)),
    // The rows are made of the features alone, and the rest of the scene is another one each second.
    [byAgent, clips, features],
  );
  return <Drawn {...given} {...{ scene, clips, rows }} by={byAgent ? "agent" : "feature"} />;
}

function ByFile(given: Given) {
  const rows = useFileRows() ?? [];
  return <Drawn {...given} rows={rows} by="file" />;
}

/** What a group is called, and what stands below its name. */
interface Head {
  name: string;
  title: string;
  below: string | null;
  /** It is a word and not a number. */
  words?: boolean;
}

/** So near the old end of the plan stands beside the new one that both are one. */
const SAME_END = 0.4 * MINUTE;
/** So long both ends are shown after the plan changed. */
const TELLS_CHANGE = 5 * MINUTE;
/** The hatched time without news is so wide at most. */
const SILENT = 360;
/** So much is free behind a clip. */
const FREE = 2;

function Drawn({
  rise,
  children,
  known,
  scene,
  clips,
  rows,
  by,
}: Given & { rows: readonly RowGroup[]; by: "feature" | "agent" | "file" }) {
  const [box, setBox] = useState<HTMLElement | null>(null);
  const [rowsBox, setRowsBox] = useState<HTMLElement | null>(null);
  const size = useSize(box);
  const wide = useTimeline((chosen) => chosen.wide);
  const chosen = useTimeline(({ right, step }) => (right === "step" ? step : null));
  const times = useTimes(known);
  const { at, line, now, heard, isAway, seen } = times;
  const isPast = at !== null;
  const byFile = by === "file";

  // ---- what stands in the rows
  const { calls } = scene;
  const groups = useGroups(rows, scene, byFile);

  const past = usePastScene(at, (then) =>
    then ? Object.fromEntries(then.features.map(({ id, percent }) => [id, percent])) : null,
  );

  const headOf = ({ id, call }: Group): Head => {
    const plain = (name: string, below: string | null = null) => ({ name, title: name, below });
    // A conversation can be called as a feature is: it says whose it is.
    if (call !== null) {
      const own = calls.find((one) => one.id === call);
      // The name of its computer stands beside it, and takes the room of the longer one.
      const agent = own ? agentName(own.agent, !own.place) : null;
      return { ...plain(own?.title ?? "", agent), words: true };
    }
    if (by === "agent") {
      const agent = calls.find((one) => one.agent === id)?.agent;
      // What nobody is there for is to do.
      if (!agent) return plain(t("kit.state.todo"));
      const does = isAway ? t("board.does.silent") : doesWord(doesOf(agent, scene, clips.done));
      return { ...plain(agentName(agent, true), does), words: true };
    }
    if (byFile) {
      const done = rows.find((row) => row.id === id)?.rows.flatMap((row) => row.done) ?? [];
      const sum = { added: 0, removed: 0 };
      for (const { from, lines } of done)
        if (from <= line) {
          sum.added += lines.added;
          sum.removed += lines.removed;
        }
      const said = [sum.added && `+${sum.added}`, sum.removed && `−${sum.removed}`];
      return {
        name: id.split("/").at(-1) ?? id,
        ...{ title: id, below: said.filter(Boolean).join(" ") || null },
      };
    }
    const feature = scene.features.find((one) => one.id === id);
    const percent = isPast ? (past?.[id] ?? null) : (feature?.percent ?? null);
    return plain(feature?.name ?? "", percent === null ? null : `${Math.round(percent)}%`);
  };

  // ---- which of them are seen
  const shown = groups.flatMap((group) => {
    const lanes = group.lanes.flatMap(({ id, pieces }) => {
      const own = within(pieces, seen.from, seen.to, heard).filter((piece) =>
        isShown(piece, isPast, isAway),
      );
      return own.length > 0 ? [{ id, pieces: own }] : [];
    });
    // A feature stands there also with nothing in it.
    const stays = by === "feature" && group.call === null && group.id !== "";
    return lanes.length > 0 ? [{ group, lanes }] : stays ? [{ group, lanes: [NOTHING] }] : [];
  });

  // ---- where they stand
  const { width = 0, height = 0 } = size ?? {};
  const laid = laidOut(
    shown.map(({ lanes }) => lanes.length),
    { width, height, wide, byFile },
  );
  const { row, x, room } = laid;
  const across = Math.max(1, width - x - RIGHT);
  const scale = scaleOf(x, across, seen.from, seen.to);
  const perMs = scale.perMinute / MINUTE;
  const { origin, shift } = useOrigin(seen, perMs, across);
  const moves = useStand((stand) => stand.moves);
  // The same rows in the same places are the same columns: what is seen is another one in each picture.
  const places = JSON.stringify(
    shown.map(({ lanes }, i) => [laid.groups[i]!.top, lanes.map(({ id }) => id)]),
  );
  const columns = useMemo(() => {
    const own = (pieces: readonly Piece[]) =>
      pieces.filter((piece) => isShown(piece, isPast, isAway));
    const all = shown.flatMap(({ group, lanes }, i) =>
      lanes.flatMap(({ id }, lane): Standing[] => {
        const of = (key: string) => own(group.lanes.find((one) => one.id === key)?.pieces ?? []);
        const above = wide && !byFile ? of(lanes[lane - 1]?.id ?? "") : null;
        const top = laid.groups[i]!.top + laneTop(lane, row);
        return of(id).map((piece) => ({
          ...{ piece, top, above: piece.look === "asks" ? above : null },
        }));
      }),
    );
    return columnsOf(all, ({ piece }) => piece);
  }, [groups, places, row, isPast, isAway, wide, byFile]);
  const drawn = useTurns(columnsIn(columns, seen.from, seen.to), perMs);
  const top = wide ? 0 : ABOVE;
  const below = top + RULER;
  const scrolls = laid.height > room + 1;
  const { least, most } = laid.needs;
  useLayoutEffect(() => {
    if (size) useStand.setState({ x, width: across, needs: { least, most } });
  }, [size, x, across, least, most]);
  useHands(box, times, scrolls);

  const isIn = line >= seen.from && line <= seen.to;
  const place = scale.at(line);

  // ---- what is pressed
  const open = (event: MouseEvent | KeyboardEvent, twice: boolean) => {
    const clip =
      event.target instanceof Element ? event.target.closest<HTMLElement>("[data-clip]") : null;
    const { step, file } = clip?.dataset ?? {};
    if (step === undefined) return;
    event.stopPropagation();
    const { set } = useTimeline.getState();
    set({ step, right: "step", ...(file && { file }), ...(twice && { page: "step" }) });
  };
  const press = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (!(event.target instanceof Element) || !event.target.matches("[data-clip]")) return;
    event.preventDefault();
    open(event, false);
  };
  const lead = (event: KeyboardEvent) => {
    const { key, shiftKey, ctrlKey, altKey, metaKey } = event;
    if (ctrlKey || altKey || metaKey) return;
    if (key === "ArrowLeft" || key === "ArrowRight") {
      const to = key === "ArrowLeft" ? -1 : 1;
      showAt(times, shiftKey ? line + to * MINUTE : besideOf(clips, times, to));
    } else if (key === "Home") showAt(times, times.start);
    else if (key === "End") showAt(times, now);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div className={names("tl-board", wide && "tl-board-wide")} ref={setBox}>
      {size && (
        <>
          <Ruler scale={scale} top={top} line={isIn ? place : null} />
          <Ground scale={scale} top={below} ahead={isPast ? null : now} />
          <div
            ref={setRowsBox}
            className={names("tl-rows", scrolls && "tl-rows-scroll")}
            style={{ top: below }}
            data-scrolls={scrolls ? "" : undefined}
            onClick={(event) => open(event, false)}
            onDoubleClick={(event) => open(event, true)}
            onKeyDown={press}
          >
            <div style={{ height: laid.height }}>
              {shown.map(({ group, lanes }, i) => {
                const { top: begin, height: high } = laid.groups[i]!;
                const { name, title, below: under, words } = headOf(group);
                const places = placesOf(lanes, calls);
                return (
                  <div
                    key={group.id}
                    className={names(
                      "tl-head",
                      byFile ? "tl-head-file" : high < 40 && "tl-head-one",
                    )}
                    style={{ top: begin, height: high, left: LEFT, width: laid.names }}
                    data-group={group.id}
                    {...tip([title, ...places.map(whereText)].join(", "))}
                  >
                    <b>{name}</b>
                    <Under words={words === true} places={places}>
                      {under}
                    </Under>
                  </div>
                );
              })}
              {laid.groups.slice(0, -1).map(({ top: begin, height: high }) => (
                <i
                  key={begin}
                  className="tl-rowline"
                  style={{ top: begin + high + 7, left: LEFT, right: RIGHT }}
                />
              ))}
              <div
                className={names("tl-shown", moves && "tl-shown-moves")}
                style={{ left: x, width: across }}
              >
                <div className="tl-ground" style={{ transform: `translateX(${shift}px)` }}>
                  {drawn.map(({ column, perMs: own }) => (
                    <div
                      key={column.key}
                      className={names(
                        "tl-column",
                        chosen !== null &&
                          column.items.some(({ piece }) => piece.step === chosen) &&
                          "tl-column-chosen",
                      )}
                      style={placeOf({ column, perMs: own }, origin, perMs)}
                    >
                      <Column
                        {...{ column, chosen }}
                        perMs={own}
                        height={row}
                        from={column.from < seen.from ? seen.from : null}
                        to={Math.max(column.end, column.until) > seen.to ? seen.to : null}
                        heard={column.end === Infinity ? heard : 0}
                        pale={isPast ? timeFor(column, at) : null}
                        isWide={wide}
                        isMoving={moves && (column.from < seen.from || column.until > seen.to)}
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
          {wide && !isPast && !isAway && <Ends {...{ scene, scale, now, top: below }} />}
          {isPast && now >= seen.from && now <= seen.to && (
            <button
              type="button"
              className="tl-real"
              style={{ left: scale.at(now), top: below }}
              onClick={() => showAt(times, now)}
            >
              <span>{t("board.now", { time: clock(now) })}</span>
            </button>
          )}
          {isAway && !isPast && heard < seen.to && (
            <Silent {...{ scale, heard, line: place, top: below }} />
          )}
          {isIn && (
            <div
              className="tl-line"
              style={{ left: place - 1, top: top - rise }}
              role="slider"
              tabIndex={0}
              aria-label={t("board.line")}
              aria-valuemin={0}
              aria-valuemax={Math.round((heard - times.start) / MINUTE)}
              aria-valuenow={Math.round((line - times.start) / MINUTE)}
              aria-valuetext={clock(line)}
              data-line=""
              onKeyDown={lead}
            >
              <span style={{ top: rise }}>{clock(line)}</span>
            </div>
          )}
          {children?.({
            ...{ scale, top: below, row, rows: rowsBox },
            pieces: shown.flatMap(({ lanes }, i) =>
              lanes.flatMap(({ pieces }, lane) =>
                pieces.map((piece) => ({ piece, top: laid.groups[i]!.top + laneTop(lane, row) })),
              ),
            ),
          })}
        </>
      )}
    </div>
  );
}

const NOTHING: { id: string; pieces: readonly Piece[] } = { id: "", pieces: [] };

/** What stands below a name, with the paired computers its conversations are on (section 15.2). */
function Under({
  children,
  words,
  places: [first, ...others],
}: {
  children: string | null;
  words: boolean;
  places: readonly Place[];
}) {
  const said = children !== null && (
    <span className={words ? "tl-head-does" : undefined}>{children}</span>
  );
  if (!first) return said;
  return (
    <>
      <div className="tl-head-on">
        {said}
        <Where place={first} />
      </div>
      {/* Each has a row of its own there, so there is a line for its name too. */}
      {others.map((place) => (
        <Where key={place.computer} place={place} />
      ))}
    </>
  );
}

/** When the plan is expected to be done, in the wide board: for a while beside when it was before. */
function Ends({
  scene: { plan, end, changed },
  scale,
  now,
  top,
}: {
  scene: Scene;
  scale: ReturnType<typeof scaleOf>;
  now: number;
  top: number;
}) {
  if (!plan || !end || end.at === null || !end.estimate) return null;
  const isSeen = (time: number) => time > now && time > scale.from && time < scale.to;
  const before =
    changed && now - changed.at < TELLS_CHANGE && changed.end.before !== null
      ? changed.end.before
      : null;
  const isOther = before !== null && Math.abs(before - end.at) > SAME_END;
  const room = scale.x + scale.width - scale.at(end.at) - 10;
  return (
    <>
      {isSeen(end.at) && (
        <div className="tl-done" style={{ left: scale.at(end.at), top }}>
          <span style={{ maxWidth: Math.max(40, room) }}>
            {isOther ? clock(end.at) : t("board.done", { plan: plan.title })}
          </span>
        </div>
      )}
      {isOther && isSeen(before) && (
        <div className="tl-done tl-done-before" style={{ left: scale.at(before), top }}>
          <span>{clock(before)}</span>
        </div>
      )}
    </>
  );
}

/** Nothing is known since the host went away. */
function Silent({
  scale: { x, width, at },
  heard,
  line,
  top,
}: {
  scale: ReturnType<typeof scaleOf>;
  heard: number;
  line: number;
  top: number;
}) {
  const left = Math.max(x, at(heard) + FREE);
  const words = Math.min(120, Math.max(0, line - at(heard))) + 12;
  return (
    <div
      className="tl-silent"
      style={{ left, top, width: Math.min(SILENT, Math.max(0, x + width - left)) }}
    >
      <em style={{ left: words }}>{t("board.silent", { time: clock(heard) })}</em>
    </div>
  );
}
