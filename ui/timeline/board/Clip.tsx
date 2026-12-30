// One clip of the time board (docs/design/canvas-timeline/SPEC.md 8.2).
import { memo } from "react";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { AgentMark, agentName } from "../../kit/AgentMark.tsx";
import { StateMark } from "../../kit/StateMark.tsx";
import { useLanguage } from "../../l10n/react.ts";
import { isAway } from "../../where/index.ts";
import { fit, FONTS, measureIn } from "./name.ts";
import { patternOf } from "./pattern.ts";
import type { Piece } from "./pieces.ts";
import { aboutWord, clock, pieceWords, undoneWords } from "./words.ts";

export interface ClipProps {
  piece: Piece;
  /** The place in its column and how much of it is seen, both in parts of the width of the column. */
  left: string;
  share: string;
  top: number;
  /** The px of what is seen: what the name and the pattern are made for. */
  width: number;
  height: number;
  /** The time at its left edge, and the end of what goes on. */
  from: number;
  now: number;
  perMs: number;
  /** It goes on behind the right edge. */
  isCut: boolean;
  /** It began after the moment that is shown. */
  isPale: boolean;
  isChosen: boolean;
  /** In the wide board: how long a step is expected to take. */
  isWide: boolean;
  /** In the wide board: the name over a clip that waits, from its left or up to its right edge. */
  flag: "left" | "right" | null;
}

/** Two lines of a name need a row so high. */
const TALL = 40;
/** A lower row has room for the name or for the pattern. */
const LOW = 34;
/** Where the pattern begins: below two lines, below one, without a name, and in a low row. */
const TOP = { two: 42, one: 25, none: 6, low: 2 };
const BOTTOM = 6;
const LEAST_PATTERN = 8;
/** The words on how long it takes need a row so high, and so much beside them. */
const ABOUT = { row: 44, beside: 12, agent: 110 };
/** The mark of a step that an undo set back, with its space, and the narrowest clip that has it. */
const BACK = { size: 15, mark: 21, least: 26 };

const FREE = 2;

const px = (value: number): number => Math.round(value * 100) / 100;

function Work({ piece, top, props }: { piece: Piece; top: number; props: ClipProps }) {
  const { from, now, perMs, width, height: row } = props;
  const height = row - top - BOTTOM;
  if (height < LEAST_PATTERN) return null;
  const made = patternOf(piece.parts, { from, now, perMs, width, height });
  // In a narrower clip nobody can tell the patterns apart. That a check failed is seen in any.
  const isWide = width >= LEAST_PATTERN;
  if (!isWide && made.failed.length === 0) return null;
  return (
    <span className="tl-pattern" style={{ top }} aria-hidden="true">
      {isWide && (
        <svg viewBox={`0 0 ${px(width)} ${height}`} height={height} preserveAspectRatio="none">
          {made.dots && <path className="tl-pattern-dots" d={made.dots} />}
          {made.dashes && <path className="tl-pattern-even" d={made.dashes} />}
          {made.even && <path className="tl-pattern-even" d={made.even} />}
          {made.bars && <path className="tl-pattern-bars" d={made.bars} />}
        </svg>
      )}
      {made.failed.map(({ left, width: wide }) => (
        <i
          key={left}
          className="tl-pattern-failed"
          style={{ left: `${(left / width) * 100}%`, width: `${(wide / width) * 100}%`, height }}
        />
      ))}
    </span>
  );
}

export const Clip = memo(function Clip(props: ClipProps) {
  useLanguage();
  const { piece, left, share, top, width, height, now, isCut, isPale, isChosen, isWide, flag } =
    props;
  const { look, agent, step, name, named, number, minutes, undone = null, alike } = piece;
  const words = pieceWords(piece, now);
  const place = { left, top, height };

  if (look === "end")
    return (
      <div className={names("tl-end", isPale && "tl-clip-pale")} style={place} {...tip(words)}>
        <i />
        <em>{clock(piece.from)}</em>
      </div>
    );

  const isAhead = look === "ahead";
  const isWork = look === "work";
  const hasName = named && (isWork || isAhead || look === "dropped");
  const isBack = undone !== null && width >= BACK.least;
  const label = hasName
    ? fit(name, isBack ? width - BACK.mark : width, {
        mark: agent !== null && (isWork || alike),
        tall: height >= TALL,
        measure: measureIn(isAhead ? FONTS.expected : FONTS.done),
      })
    : null;
  const isTwo = label?.lines.length === 2;
  const small = measureIn(FONTS.small);
  const hasRoom = (words: string) => width > small(words) + ABOUT.beside;
  const about = minutes === null ? "" : aboutWord(minutes);
  const hasAbout =
    isWide && about !== "" && label !== null && !isTwo && height > ABOUT.row && hasRoom(about);
  // That an undo set it back goes before how long it takes, also where the row is lower.
  const back =
    undone !== null && label !== null && !isTwo && height >= TALL
      ? undoneWords(undone).find(hasRoom)
      : undefined;
  const own = number === null ? "" : String(number);
  const isMute = isAway(piece.place ?? null);
  // What waits, and what a step of the plan did, opens the step.
  const opens = step !== null && !isMute;
  return (
    <div
      className={names(
        "tl-clip",
        `tl-clip-${look}`,
        label && "tl-clip-named",
        isMute ? "tl-clip-mute" : agent && `kit-of-${agent}`,
        isWork && piece.to === null && "tl-clip-open",
        isCut && "tl-clip-cut",
        piece.held && "tl-clip-held",
        piece.isNew && "tl-clip-new",
        undone !== null && "tl-clip-undone",
        piece.faint && "tl-clip-faint",
        isPale && "tl-clip-pale",
        isChosen && "tl-clip-chosen",
      )}
      style={{ ...place, width: `calc(${share} - ${FREE}px)` }}
      data-clip={piece.id}
      data-look={look}
      data-step={opens ? step : undefined}
      data-file={piece.file ?? undefined}
      role={opens ? "button" : "img"}
      tabIndex={opens ? (isAhead ? -1 : 0) : undefined}
      aria-label={words}
      {...tip(words)}
    >
      {isBack && !label && (
        <b className="tl-clipname">
          <StateMark state="undone" size={BACK.size} />
        </b>
      )}
      {label && (
        <b
          className={names(
            "tl-clipname",
            isTwo && "tl-clipname-two",
            label.cut && "tl-clipname-cut",
          )}
        >
          {isBack && <StateMark state="undone" size={BACK.size} />}
          {label.mark && agent && <AgentMark agent={agent} size={13} mono named />}
          <span>
            {label.lines[0]}
            {isTwo && <br />}
            {label.lines[1]}
          </span>
        </b>
      )}
      {isWork && !(height < LOW && label) && (
        <Work
          piece={piece}
          props={props}
          top={
            isTwo ? TOP.two : height < LOW ? TOP.low : label || height >= TALL ? TOP.one : TOP.none
          }
        />
      )}
      {back !== undefined && (
        <em className={names("tl-clipnote", height <= ABOUT.row && "tl-clipnote-low")}>{back}</em>
      )}
      {hasAbout && back === undefined && (
        <em className="tl-clipnote">
          {alike && agent && width > ABOUT.agent ? `${agentName(agent)}, ${about}` : about}
        </em>
      )}
      {look === "asks" && own !== "" && width >= measureIn(FONTS.done)(own) + ABOUT.beside && (
        <b className="tl-clipname">{own}</b>
      )}
      {flag && <b className={names("tl-flag", `tl-flag-${flag}`)}>{name}</b>}
    </div>
  );
});
