// The two rows below the request: what follows when it is allowed and when it is denied, on one line of
// time and with the answers in them (SPEC.md 8.4). A narrow window has them below each other without the
// line of time, each with what is to come (chapter 12).
import { useId, useRef, type ReactNode, type RefObject } from "react";
import { names } from "../../base/names.ts";
import { useSize } from "../../canvas/apply/size.ts";
import { t } from "../../l10n/index.ts";
import { Clip } from "../board/Clip.tsx";
import { within, type Piece } from "../board/pieces.ts";
import { Ground, Ruler } from "../board/Ruler.tsx";
import { clock } from "../board/words.ts";
import { scale, type Scale } from "../scale.ts";
import {
  LINE,
  lineOf,
  placesOf,
  RULER,
  topOf,
  type Course,
  type Places,
  type Row as At,
  type Size,
} from "./lay.ts";
import type { Answered } from "./use.ts";

const MINUTE = 60_000;
/** A piece is so wide at least, and so much is free behind it. */
const LEAST_WIDTH = 3;
const FREE = 2;

function Pieces({
  lanes,
  line,
  height,
  now,
}: {
  lanes: readonly (readonly Piece[])[];
  line: Scale;
  height: number;
  now: number;
}) {
  return lanes.map((lane, i) =>
    within(lane, line.from, line.to, now).map((piece) => {
      const from = Math.max(piece.from, line.from);
      const end = Math.min(piece.to ?? now, line.to);
      const share = line.at(end) - line.at(from);
      return (
        <Clip
          key={piece.id}
          {...{ piece, from, height }}
          left={`${line.at(from)}px`}
          share={`${share}px`}
          top={topOf(height, i)}
          width={Math.max(LEAST_WIDTH, share - FREE)}
          now={end}
          perMs={line.perMinute / MINUTE}
          isCut={false}
          isPale={false}
          isChosen={false}
          isWide
          flag={null}
        />
      );
    }),
  );
}

/** What a row comes to. */
const comesTo = (end: number | null): string =>
  end === null ? t("time.drift.unknown") : t("time.ask.ends", { time: clock(end) });

const lastOf = (lanes: Answered["lanes"]): number | null =>
  lanes
    .flat()
    .reduce<number | null>(
      (last, { look, to }) => (look === "ahead" && to !== null && to > (last ?? 0) ? to : last),
      null,
    );

const courseOf = ({ now, past, lanes, end, isHeld }: Answered): Course => ({
  ...{ now, end, isOpen: !isHeld, last: lastOf(lanes) },
  work: past.findLast(({ look }) => look === "work") ?? null,
});

// ---- on one line of time ---------------------------------------------------------------------

const NOT_YET: Size = { width: 0, height: 36 };

function Row({
  name,
  text,
  at,
  places,
  box,
  answers,
  children,
}: {
  name: string;
  text: string;
  at: At;
  places: Places;
  /** Around the answers: they are measured. */
  box: RefObject<HTMLDivElement | null>;
  answers: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="tl-ask-row" style={{ top: at.top, height: at.height }} aria-labelledby={id}>
      <div className="tl-ask-name">
        <h3 id={id}>{name}</h3>
        <p>{text}</p>
      </div>
      {children}
      <div
        ref={box}
        className="tl-ask-answers"
        style={{ left: places.left, top: at.answers, maxWidth: places.room }}
      >
        {answers}
      </div>
    </section>
  );
}

export interface RowsProps {
  answered: Answered;
  /** The width of the view, and the height below the request. */
  width: number;
  height: number;
  isWide: boolean;
  allow: ReactNode;
  deny: ReactNode;
}

/** So near to the right edge the time of now stands before its line. */
const NOW_LABEL = 30;

export function Rows({ answered, width, height, isWide, allow, deny }: RowsProps) {
  const { now, past, lanes, end } = answered;
  const first = useRef<HTMLDivElement>(null);
  const second = useRef<HTMLDivElement>(null);
  const answers = [useSize(first) ?? NOT_YET, useSize(second) ?? NOT_YET] as const;
  const line = lineOf(courseOf(answered), width, isWide);
  const places = placesOf({ scale: line, now, end, lanes, height, isWide, answers });
  const { lane, rows, rule } = places;
  const place = line.at(now);
  const common = { line, now, height: lane };
  return (
    <div
      className={names("tl-ask-rows", isWide && "tl-ask-rows-wide")}
      style={{ minHeight: places.height }}
    >
      <Ground scale={line} top={RULER + 24} ahead={answered.isHeld ? null : now} />
      <Ruler scale={line} top={RULER} line={place} />
      <i className="tl-ask-rule" style={{ top: rule }} />
      <div className="tl-ask-now" style={{ left: place, top: LINE }}>
        <span
          className={names(place + NOW_LABEL > width && "tl-ask-now-last")}
          style={{ top: RULER - LINE }}
        >
          {clock(now)}
        </span>
      </div>
      <Row
        name={t("time.ask.allow")}
        text={comesTo(end)}
        {...{ at: rows[0], places, box: first, answers: allow }}
      >
        <Pieces lanes={lanes} {...common} />
        {end !== null && (
          <div className="tl-ask-end" style={{ left: line.at(end) }}>
            <span>{clock(end)}</span>
          </div>
        )}
      </Row>
      <Row
        name={t("time.ask.deny")}
        text={t("time.ask.none")}
        {...{ at: rows[1], places, box: second, answers: deny }}
      >
        <Pieces lanes={[past]} {...common} />
      </Row>
    </div>
  );
}

// ---- below each other ------------------------------------------------------------------------

/** The height of a lane, and what is seen behind the end. */
const STRIP = 48;
const BEHIND = MINUTE;
const SIDE = 16;

function Option({ name, text, children }: { name: string; text: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="tl-ask-option" aria-labelledby={id}>
      <div>
        <h3 id={id}>{name}</h3>
        <p>{text}</p>
      </div>
      {children}
    </section>
  );
}

export function Options({ answered, width, allow, deny }: Omit<RowsProps, "height" | "isWide">) {
  const { now, lanes, end } = answered;
  const ahead = lanes
    .map((lane) => lane.filter(({ look }) => look === "ahead"))
    .filter((lane) => lane.length > 0);
  const until = Math.max(end ?? now, lastOf(lanes) ?? now) + BEHIND;
  const line = scale(0, Math.max(1, width - 2 * SIDE), now, until);
  return (
    <>
      <Option name={t("time.ask.allow")} text={comesTo(end)}>
        {ahead.length > 0 && (
          <div className="tl-ask-strip" style={{ height: topOf(STRIP, ahead.length) }}>
            <Pieces lanes={ahead} {...{ line, now }} height={STRIP} />
          </div>
        )}
        <div className="tl-ask-answers">{allow}</div>
      </Option>
      <Option name={t("time.ask.deny")} text={t("time.ask.none")}>
        <div className="tl-ask-answers">{deny}</div>
      </Option>
    </>
  );
}
