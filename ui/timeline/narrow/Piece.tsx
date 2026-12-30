// One piece of the narrow timeline: a clip of the board, turned (SPEC.md chapter 12). A press opens the
// view of its step.
import { memo } from "react";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { agentName } from "../../kit/AgentMark.tsx";
import { StateMark } from "../../kit/StateMark.tsx";
import { useLanguage } from "../../l10n/react.ts";
import { isAway } from "../../where/index.ts";
import { FONTS, measureIn } from "../board/name.ts";
import type { Piece as Of } from "../board/pieces.ts";
import { clock, pieceWords, undoneWords } from "../board/words.ts";
import { useTimeline } from "../state.ts";
import type { Placed } from "./lay.ts";
import { FONT, linesIn } from "./wrap.ts";

export interface PieceProps extends Placed {
  /** The end of what goes on: only a piece that does is drawn again with it. */
  now: number;
}

/** The line above the name of a step that an undo set back: its mark, and the words beside that. */
const BACK = { size: 13, high: 16, least: 20, beside: 26 };

const openStep = (step: string) => useTimeline.getState().set({ step, page: "step" });

/** The step, whose work it is, and when, in the words of the board. */
function wordsOf(piece: Of, now: number): string {
  const { name, agent } = piece;
  const who = agent === null ? null : agentName(agent, true);
  return pieceWords({ ...piece, name: [name, who].filter(Boolean).join(", ") }, now);
}

export const Piece = memo(function Piece({
  piece,
  now,
  left,
  width,
  top,
  height,
  isRest,
  isOpen,
  isPale,
  tag,
}: PieceProps) {
  useLanguage();
  const { look, agent, name, named, undone = null, place: at = null } = piece;
  const isMute = isAway(at);
  const step = isMute ? null : piece.step;
  const words = wordsOf(piece, now);
  const place = { left, top, width, height };
  if (look === "end")
    return (
      <div
        className={names("tl-n-end", isPale && "tl-n-pale")}
        style={place}
        role="img"
        aria-label={words}
        data-piece={piece.id}
        data-look={look}
        {...tip(words)}
      >
        {tag && <em className={`tl-n-end-${tag}`}>{clock(piece.from)}</em>}
      </div>
    );
  const isBack = undone !== null && !isRest && height >= BACK.least && width >= BACK.least;
  const room = width - BACK.beside;
  const back = isBack
    ? undoneWords(undone).find((one) => measureIn(FONTS.small)(one) <= room)
    : undefined;
  const lines =
    named && !isRest && (look === "work" || look === "ahead")
      ? linesIn(name, width, isBack ? height - BACK.high : height, measureIn(FONT))
      : [];
  const all = {
    className: names(
      "tl-n-piece",
      `tl-n-${look}`,
      isMute ? "tl-n-mute" : agent && `kit-of-${agent}`,
      isOpen && "tl-n-open",
      isRest && "tl-n-rest",
      piece.held && "tl-n-held",
      piece.isNew && "tl-n-new",
      undone !== null && "tl-n-undone",
      piece.faint && "tl-n-faint",
      isPale && "tl-n-pale",
    ),
    style: place,
    "data-piece": piece.id,
    "data-look": look,
    "data-step": step ?? undefined,
    ...tip(words),
  };
  const text = (
    <>
      {isBack && (
        <em className="tl-n-back">
          <StateMark state="undone" size={BACK.size} />
          {back}
        </em>
      )}
      {lines.length > 0 && (
        <b className="tl-n-name">
          {lines.map((line, i) => (
            // The lines of one name have no other names than their places.
            <span key={i}>{line}</span>
          ))}
        </b>
      )}
    </>
  );
  // The rest of one that crosses the line is the same piece: it is named and reached once.
  if (isRest)
    return <div {...all} aria-hidden="true" onClick={step ? () => openStep(step) : undefined} />;
  if (step === null)
    return (
      <div {...all} role="img" aria-label={words}>
        {text}
      </div>
    );
  return (
    <button type="button" {...all} aria-label={words} onClick={() => openStep(step)}>
      {text}
    </button>
  );
});
