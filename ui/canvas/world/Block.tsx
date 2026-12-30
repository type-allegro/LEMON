// The blocks of the plan at 100 % (docs/canvas-timeline.md section 12): a step in each of its six
// looks, the plan above all, the end below, and the head of a feature.
import { memo, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { Tool } from "../../../shared/journal.ts";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { AgentMark, AgentMarks } from "../../kit/AgentMark.tsx";
import { Source } from "../../kit/Source.tsx";
import { StateMark } from "../../kit/StateMark.tsx";
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { markOf } from "../../scene/mark.ts";
import type { StepLook } from "../../scene/types.ts";
import type { Place } from "../../state/far.ts";
import { isAway as isPlaceAway, Where } from "../../where/index.ts";
import type { Goal } from "./goal.ts";
import { isNarrow, type Box } from "./layout.ts";
import type { Preview } from "./preview.ts";
import type { Conflict } from "./shown.ts";

const placed = ({ x, y, w, h }: Box): CSSProperties => ({ left: x, top: y, width: w, height: h });

/** Enter and the space bar do what a click does. */
const pressed = (run: () => void) => (event: KeyboardEvent) => {
  if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  run();
};

const Pin = ({ number }: { number: number }) => (
  <em className="cv-pin" role="img" aria-label={t("canvas.step.request", { number })}>
    {number}
  </em>
);

const Name = ({ children }: { children: string }) => (
  <b className="cv-name" data-tip-cut="">
    {children}
  </b>
);

/** How the light runs around a block. Not all of them at the same place. */
const BEAM_MS = 5500;
function Beam({ id, w, h }: { id: string } & Pick<Box, "w" | "h">) {
  const from = [...id].reduce((sum, letter) => sum * 31 + letter.charCodeAt(0), 0) % BEAM_MS;
  return (
    <svg className="cv-beam" width={w} height={h} aria-hidden="true">
      <rect
        {...{ x: 1, y: 1, width: w - 2, height: h - 2, rx: 11, pathLength: 100 }}
        style={{ animationDelay: `-${from}ms` }}
      />
    </svg>
  );
}

/** The lines that were changed last, with the place where the agent writes, or a test that failed. */
const Code = ({ preview: { kind, lines }, writes }: { preview: Preview; writes: boolean }) => (
  <div className={`cv-code cv-code-${kind}`} aria-hidden="true">
    {lines.map(({ text, isGone }, i) => (
      <div key={i} className={names("cv-code-line", isGone && "cv-code-gone")}>
        <span data-tip-cut="">{text}</span>
        {writes && i === lines.length - 1 && <s className="cv-caret" />}
      </div>
    ))}
  </div>
);

/** Two answers to the same example, and whose they are. */
const Answers = ({ input, answers }: Conflict) => (
  <div className="cv-answers">
    {input !== null && <code data-tip-cut="">{input}</code>}
    <div>
      {answers.map(({ side, agents, answer }) => (
        <span key={side}>
          <AgentMarks agents={agents} size={13} />
          {answer !== null && <span data-tip-cut="">{answer}</span>}
        </span>
      ))}
    </div>
  </div>
);

export interface StepBlockProps {
  id: string;
  name: string;
  look: StepLook;
  /** When an undo set it back, null for every other step. */
  undone: number | null;
  /** Since when its conversation is at a usage limit, null for every other step: nothing moves then. */
  limit: number | null;
  box: Box;
  agents: readonly Tool[];
  /** The second line, null for none. */
  line: string | null;
  /** How much of it is done, null where nobody says. */
  part: number | null;
  /** The request it waits for: its number, how many minutes, and two answers that are asked about. */
  number: number | null;
  waited: number | null;
  conflict: Conflict | null;
  preview: Preview | null;
  isNew: boolean;
  isChosen: boolean;
  /** The request the pointer is on holds it. */
  isHeld: boolean;
  /** The host is away: nothing moves. */
  isAway: boolean;
  /** The paired computer its conversation is on, null for this one (section 15.2). */
  place: Place | null;
  onPress: (id: string) => void;
}

export const StepBlock = memo(function StepBlock(props: StepBlockProps) {
  const { id, name, look, undone, limit, box, agents, line, part, number } = props;
  const { waited, conflict, preview } = props;
  const { isNew, isChosen, isHeld, place, onPress } = props;
  useLanguage();
  const isMute = isPlaceAway(place);
  // Nobody knows what goes on at a paired computer that is away.
  const isAway = props.isAway || isMute;
  const agent = isMute ? undefined : agents[0];
  const doing = look === "doing";
  const goesOn = doing && limit === null;
  // Whose two answers they are stands beside each.
  const marks = look === "todo" || look === "dropped" || conflict ? [] : agents;
  return (
    <div
      className={names(
        "cv-block",
        `cv-${look}`,
        undone !== null && "cv-undone",
        isMute && "cv-mute",
        isNarrow(box.w) && "cv-narrow",
        doing && agent && `kit-of-${agent}`,
        isNew && look !== "dropped" && "cv-new",
        isHeld && "cv-held",
        isChosen && "cv-chosen",
      )}
      style={placed(box)}
      data-step={id}
      role="button"
      tabIndex={0}
      aria-expanded={isChosen}
      onClick={() => onPress(id)}
      onKeyDown={pressed(() => onPress(id))}
    >
      {goesOn && !isAway && <Beam id={id} w={box.w} h={box.h} />}
      <div className="cv-title">
        {look === "dropped" ? (
          <span className="ui-unseen">{t("kit.state.dropped")}</span>
        ) : (
          <StateMark
            state={markOf({ look, undone, limit })}
            color={goesOn && agent ? "var(--a)" : undefined}
            part={part ?? undefined}
          />
        )}
        <Name>{name}</Name>
      </div>
      {(line !== null || marks.length > 0) && (
        <div className="cv-line">
          {marks.length > 0 && <AgentMarks agents={marks} size={14} />}
          {marks.length > 0 && <Where place={place} />}
          {line !== null && (
            // A narrow block has room for a part of the sentence alone.
            <span
              data-tip-cut=""
              {...(undone !== null && tip(t("kit.undone.at", { time: clockTime(undone) })))}
              {...(limit !== null && tip(t("kit.state.limit")))}
            >
              {line}
            </span>
          )}
        </div>
      )}
      {conflict && <Answers {...conflict} />}
      {preview && <Code preview={preview} writes={goesOn && !isAway && preview.kind === "lines"} />}
      {waited !== null && (
        <div className="cv-waited">
          {waited < 1 ? t("canvas.step.waitsNow") : t("canvas.step.waits", { count: waited })}
          {conflict && <Where place={place} />}
        </div>
      )}
      {number !== null && <Pin number={number} />}
    </div>
  );
});

export const PlanBlock = ({ title, line, box }: { title: string; line: string; box: Box }) => (
  <div className="cv-block cv-plan" style={placed(box)}>
    <div className="cv-title">
      <StateMark state="done" />
      <Name>{title}</Name>
    </div>
    <div className="cv-line">
      <span data-tip-cut="">{line}</span>
    </div>
  </div>
);

export interface EndBlockProps {
  name: string;
  goal: Goal;
  box: Box;
  /** Opens what its request asks. */
  onOpen: (request: string) => void;
}

export function EndBlock({ name, goal, box, onOpen }: EndBlockProps) {
  const { look, line, isEstimate, request, place } = goal;
  const isMute = isPlaceAway(place);
  const open = request && !isMute && (() => onOpen(request.id));
  const inside: ReactNode = (
    <>
      <div className="cv-title">
        <StateMark state={look} />
        <Name>{name}</Name>
      </div>
      <div className="cv-line">
        <Where place={place} />
        <span data-tip-cut="">{line}</span>
        {isEstimate && <Source kind="estimate" />}
      </div>
      {request && <Pin number={request.number} />}
    </>
  );
  const own = {
    className: names("cv-block cv-end", `cv-${look}`, isMute && "cv-mute"),
    style: placed(box),
  };
  return open ? (
    <div {...own} role="button" tabIndex={0} onClick={open} onKeyDown={pressed(open)}>
      {inside}
    </div>
  ) : (
    <div {...own}>{inside}</div>
  );
}

export interface HeadProps {
  id: string;
  name: string;
  /** Null at a moment of which nobody knows it. */
  percent: number | null;
  box: Box;
}

/** The lines from the plan end this far above the name. */
const ABOVE = 8;

export const Head = memo(function Head({ id, name, percent, box: { x, y, w } }: HeadProps) {
  return (
    <div className="cv-feature" data-feature={id} style={{ left: x, top: y + ABOVE, width: w }}>
      <b data-tip-cut="">{name}</b>
      {percent !== null && <i>{percent}%</i>}
      <u>
        <s style={{ width: `${percent ?? 0}%` }} />
      </u>
    </div>
  );
});

export const Cursor = ({ agent, name, x, y, works }: { name: string; agent: Tool } & Moves) => (
  <div
    className={names("cv-cursor", `kit-of-${agent}`, works && "cv-works")}
    style={{ transform: `translate(${x}px, ${y}px)` }}
  >
    <div>
      <svg width="18" height="22" viewBox="0 0 18 22" aria-hidden="true">
        <path d="M1.5 1.5V17.2L5.7 13.6L8.9 20.4L12.1 18.9L9 12.3L14.9 11.9Z" />
      </svg>
      <span>
        <AgentMark agent={agent} size={13} mono named />
        {name}
      </span>
    </div>
  </div>
);

interface Moves {
  x: number;
  y: number;
  works: boolean;
}
