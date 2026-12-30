// The time of a step (SPEC.md 8.6): one scale, the large clip on it, and a row each for the files that
// were read, those that were changed, the checks and the words. What would lie on something else in its
// row stands below it (stack.ts), and the rows below move down by as much.
import { useMemo, type CSSProperties, type ReactNode } from "react";
import type { AppEvent, Call, CallId } from "../../../shared/app.ts";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { AgentMark, agentName, Source } from "../../kit/index.ts";
import { t, tc } from "../../l10n/index.ts";
import type { Part, SceneClip } from "../../scene/clips.ts";
import type { SceneStep } from "../../scene/types.ts";
import { useWords } from "../../state/words.ts";
import { usePlaces, Where } from "../../where/index.ts";
import { scale, tick, type Scale } from "../scale.ts";
import { useTimeline } from "../state.ts";
import { FailedTest } from "./FailedTest.tsx";
import { useFonts, widthOf } from "./letters.ts";
import {
  checksOf,
  filesOf,
  rangeOf,
  wordsOf,
  type CheckPiece,
  type FilePiece,
  type Span,
} from "./pieces.ts";
import { Ruler } from "./Ruler.tsx";
import { countOf, linesOf, wordsAt } from "./stack.ts";
import { waveOf } from "./wave.ts";

/** Between two pieces that follow each other. */
const GAP = 2;
/** The large clip, and a row of the clips of a step that several conversations worked on. */
const LARGE = { height: 84, inside: 10 } as const;
const ROW = { height: 64, inside: 8, apart: 5 } as const;
/** From the top of a row to its first piece, and from one line of pieces to the next. */
const TOP = 10;
const FILE_LINE = 40;
const CHECK_LINE = 46;
const WORDS_LINE = 130;
/** A narrow window has the names of the rows above them. */
const ABOVE = 22;

const box = (left: number, top: number, width?: number, height?: number): CSSProperties => ({
  ...{ left, top },
  ...(width !== undefined && { width }),
  ...(height !== undefined && { height }),
});

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const linesText = ({ lines }: FilePiece): string =>
  lines
    ? [lines.added > 0 && `+${lines.added}`, lines.removed > 0 && `−${lines.removed}`]
        .filter(Boolean)
        .join(" ")
    : "";

// ---- the clips ------------------------------------------------------------------------------

/** What was done in a clip, by its pattern. A check that failed is a red field. */
function Did({ part, to, height, ...place }: PartPlace & { part: Part; to: number }) {
  const { x, perMinute, most } = place;
  const width = ((to - part.from) / 60_000) * perMinute;
  const isFailed = part.kind === "check" && part.ok === false;
  const wave = isFailed ? null : waveOf(part, to, Math.max(1, width - 6), height, most);
  if (!isFailed && !wave) return null;
  return (
    <span
      className={names("tl-did", isFailed && "tl-did-failed")}
      style={{ left: x, width: Math.max(2, width - 3), height }}
    >
      {wave && (
        <svg width={Math.max(1, Math.floor(width - 3))} height={height} aria-hidden="true">
          <path
            d={wave.d}
            fill="none"
            stroke="currentColor"
            strokeWidth={wave.stroke}
            strokeLinecap={wave.round ? "round" : "butt"}
          />
        </svg>
      )}
    </span>
  );
}
interface PartPlace {
  x: number;
  perMinute: number;
  height: number;
  /** The most lines one edit of the step changed. */
  most: number;
}

function Clip({
  scale: { at, perMinute },
  from,
  to,
  top,
  size,
  room = Infinity,
  agent,
  open,
  parts,
  waits,
  now,
  most,
}: {
  scale: Scale;
  from: number;
  to: number;
  top: number;
  size: { height: number; inside: number };
  /** The px to the clip that follows. */
  room?: number;
  agent: Call["agent"] | null;
  open: boolean;
  parts: readonly Part[];
  waits: readonly SceneClip[];
  now: number;
  most: number;
}) {
  const left = at(from);
  return (
    <div
      className={names("tl-step-clip", agent && `kit-of-${agent}`, open && "tl-step-clip-open")}
      style={box(left, top, Math.min(room, Math.max(3, at(to) - left - GAP)), size.height)}
    >
      <div className="tl-step-did" style={{ top: size.inside }}>
        {parts.map((part) => (
          <Did
            key={`${part.kind}:${part.from}`}
            {...{ part, perMinute, most }}
            to={part.to ?? now}
            x={at(part.from) - left}
            height={size.height - 2 * size.inside}
          />
        ))}
      </div>
      {waits.map((wait) => (
        <span
          key={wait.id}
          className={names("tl-step-wait", wait.to === null && "tl-step-wait-open")}
          style={{ left: at(wait.from) - left, width: at(wait.to ?? now) - at(wait.from) }}
          {...tip(t("time.page.waits"))}
        />
      ))}
    </div>
  );
}

/** One large clip for one conversation, a row of clips for each of several as on the board. */
function Clips({ rows, ...all }: ClipsProps) {
  const { scale: line, span, now, most, top } = all;
  const [first] = rows;
  if (rows.length <= 1)
    return (
      <Clip
        scale={line}
        {...{ top, now, most, from: span.from, to: span.to, open: span.open }}
        size={LARGE}
        agent={first?.agent ?? all.agent}
        parts={first?.clips.flatMap(({ parts }) => parts) ?? []}
        waits={first?.clips.filter(({ kind }) => kind === "wait") ?? []}
      />
    );
  return rows.map(({ call, agent, clips }, i) =>
    clips.map((clip, k) => {
      // What took no time is drawn as far as the next clip leaves it room.
      const room = line.at(clips[k + 1]?.from ?? Infinity) - line.at(clip.from);
      return (
        room >= 1 && (
          <Clip
            key={`${call}:${clip.id}`}
            scale={line}
            {...{ now, most, agent, from: clip.from, to: clip.to ?? now, open: clip.to === null }}
            top={top + i * (ROW.height + ROW.apart)}
            size={ROW}
            room={room}
            parts={clip.parts}
            waits={clip.kind === "wait" ? [clip] : []}
          />
        )
      );
    }),
  );
}
interface CallRow {
  call: CallId;
  agent: Call["agent"] | null;
  clips: readonly SceneClip[];
}
interface ClipsProps {
  rows: readonly CallRow[];
  scale: Scale;
  span: Span;
  /** The agent of a step without a clip. */
  agent: Call["agent"] | null;
  top: number;
  now: number;
  most: number;
}

// ---- the pieces -----------------------------------------------------------------------------

/** Opens the file under the tab of the timeline, in the workbench. */
const openFile = (file: string) =>
  useTimeline.getState().set({ page: null, tab: "time", wide: false, file });

/** The px of a letter of the code font, and what stands round a name. */
const LETTER = 8.2;
const ROUND = 26;
const NAMED = 60;

function Files({
  pieces,
  top,
  agentOf,
}: {
  pieces: readonly (FilePiece & { left: number; width: number; line: number })[];
  top: number;
  /** Whose colour a changed file has. Without it they were read. */
  agentOf?: (call: CallId | null) => Call["agent"] | null;
}) {
  return pieces.map((piece) => {
    const { id, file, width, line } = piece;
    const name = nameOf(file);
    const counts = linesText(piece);
    const place = box(piece.left, top + TOP + line * FILE_LINE, width);
    const says = width > NAMED && name;
    if (!agentOf)
      return (
        <div key={id} className="tl-touched" style={place} {...tip(file)}>
          {says || <span className="ui-unseen">{file}</span>}
        </div>
      );
    const agent = agentOf(piece.call);
    const isRoomy = width > (name.length + counts.length) * LETTER + ROUND;
    return (
      <button
        key={id}
        type="button"
        className={names("tl-touched", "tl-touched-changed", `kit-of-${agent ?? "me"}`)}
        style={place}
        aria-label={counts ? `${file} ${counts}` : file}
        {...tip(counts ? `${file} ${counts}` : file)}
        onClick={() => openFile(file)}
      >
        {says}
        {isRoomy && counts && <em>{counts}</em>}
      </button>
    );
  });
}

/** The least width of a check, and what it has beside its counts. */
const CHECK = 54;
const CHECK_SIDES = 12;

const saysOf = ({ ok, running }: CheckPiece): string =>
  running
    ? t("time.step.check.running")
    : ok === false
      ? t("time.step.check.failed")
      : t("time.step.checks");
const countsOf = (piece: CheckPiece): string =>
  piece.tests ? `${piece.tests.passed}/${piece.tests.total}` : saysOf(piece);

function Check({ piece, style }: { piece: CheckPiece; style: CSSProperties }) {
  const { ok, tests } = piece;
  const says = saysOf(piece);
  const counts = countsOf(piece);
  return (
    <div
      className={names("tl-check", ok === false && "tl-check-failed")}
      style={style}
      {...tip(tests ? `${says} ${counts}` : says)}
    >
      {counts}
    </div>
  );
}

// ---- all of it ------------------------------------------------------------------------------

/** The name of a row, and the line below it. */
const Row = ({
  top,
  height,
  narrow,
  labels,
  width,
  children,
}: {
  top: number;
  height: number;
  narrow: boolean;
  /** The px the names have. */
  labels: number;
  width: number;
  children: ReactNode;
}) => (
  <>
    <h3 className="tl-step-row" style={narrow ? box(16, top - 18) : box(24, top, labels, 46)}>
      {children}
    </h3>
    <i
      className="tl-step-line"
      style={narrow ? box(0, top + height, width) : box(24, top + height, width - 48)}
    />
  </>
);

export interface StepTimeProps {
  step: SceneStep;
  span: Span;
  clips: readonly SceneClip[];
  events: readonly AppEvent[];
  calls: readonly Call[];
  now: number;
  project: string | null;
  narrow: boolean;
  /** The px the view has. */
  width: number;
}

export function StepTime(props: StepTimeProps) {
  useFonts();
  const { step, span, clips, events, calls, now, project, narrow, width: room } = props;
  const { from, to } = rangeOf(span);
  // In a narrow window a minute keeps the width it needs, and the time is moved sideways.
  const width = narrow ? Math.max(room, 32 + ((to - from) / 60_000) * 20) : room;
  const x0 = narrow ? 16 : room < 1180 ? 150 : 214;
  const edge = narrow ? 16 : 24;
  const line = scale(x0, width - x0 - edge, from, to);
  const right = width - 24;
  const above = narrow ? ABOVE : 0;

  const agentOf = (call: CallId | null) =>
    calls.find(({ id }) => id === call)?.agent ?? (call === null ? null : (step.agents[0] ?? null));
  const rows: CallRow[] = [...new Set(clips.map(({ call }) => call))].map((call) => ({
    ...{ call, agent: agentOf(call) },
    clips: clips.filter((clip) => clip.call === call),
  }));
  const most = Math.max(
    0,
    ...clips.flatMap(({ parts }) => parts.flatMap(({ edits }) => edits.map(({ lines }) => lines))),
  );

  const piecesOf = (kind: "read" | "edit") => {
    const pieces = filesOf(events, calls, kind, now).map((piece) => ({
      ...piece,
      left: line.at(piece.from),
      width: Math.max(3, line.at(piece.to) - line.at(piece.from) - GAP),
    }));
    const lines = linesOf(pieces);
    return { lines: countOf(lines), pieces: pieces.map((one, i) => ({ ...one, line: lines[i]! })) };
  };
  const read = piecesOf("read");
  const edited = piecesOf("edit");

  const checks = checksOf(events, calls, now).map((piece) => {
    const least = widthOf(countsOf(piece), { font: "600 14px", family: "count" }) + CHECK_SIDES;
    const wide = Math.max(CHECK, least, line.at(piece.to) - line.at(piece.from) - GAP);
    return { piece, width: wide, left: Math.min(line.at(piece.from), right - wide) };
  });
  const checkLines = linesOf(checks);
  const newest = checks.findLast(({ piece }) => !piece.running);

  const said = wordsOf(events);
  const ids = useMemo(() => said.map(({ id }) => id), [said]);
  const whole = useWords(project, ids);
  const words = wordsAt(
    said.map((event) => line.at(event.at)),
    x0,
    right,
  );
  const places = usePlaces(rows.map(({ call }) => call));
  const speakers = [
    ...new Set(said.map(({ call }) => agentOf(call)).filter((one) => one !== null)),
  ];

  // From the top to the bottom, each row below the one before.
  const tall = rows.length > 1 ? rows.length * (ROW.height + ROW.apart) - ROW.apart : LARGE.height;
  const height = {
    read: 22 + read.lines * FILE_LINE,
    edit: 18 + Math.max(2, edited.lines) * FILE_LINE,
    check: 52 + countOf(checkLines) * CHECK_LINE,
    said: 20 + Math.max(1, ...words.map(({ line }) => line + 1)) * WORDS_LINE,
  };
  const top = { clip: 32, read: 0, edit: 0, check: 0, said: 0 };
  top.read = top.clip + tall + 22 + above;
  top.edit = top.read + height.read + 16 + above;
  top.check = top.edit + height.edit + 18 + above;
  top.said = top.check + height.check + 18 + above;
  const bottom = top.said + height.said;
  const row = { narrow, width, labels: x0 - 24 - 12 };

  return (
    <div className="tl-step-scroll">
      <div className="tl-step-time" style={{ width, height: bottom + 20 }}>
        <Ruler scale={line} top={0} minutes={tick(line.perMinute)} lines={bottom} />
        {rows.length > 1 &&
          !narrow &&
          rows.map(({ call, agent }, i) => (
            <h3
              key={call}
              className="tl-step-row tl-step-who"
              style={box(24, top.clip + i * (ROW.height + ROW.apart), row.labels, ROW.height)}
            >
              {agent && <AgentMark agent={agent} named />}
              {agent && agentName(agent)}
              <Where place={places[i] ?? null} />
            </h3>
          ))}
        <Clips
          {...{ rows, span, now, most }}
          scale={line}
          top={top.clip}
          agent={step.agents[0] ?? null}
        />

        <Row {...row} top={top.read} height={height.read}>
          {t("time.step.read")}
        </Row>
        <Files pieces={read.pieces} top={top.read} />

        <Row {...row} top={top.edit} height={height.edit}>
          {t("time.step.changed")}
        </Row>
        <Files pieces={edited.pieces} top={top.edit} agentOf={agentOf} />

        <Row {...row} top={top.check} height={height.check}>
          {t("time.step.checks")}
        </Row>
        {checks.map(({ piece, left, width }, i) => (
          <Check
            key={piece.id}
            piece={piece}
            style={box(left, top.check + TOP + checkLines[i]! * CHECK_LINE, width)}
          />
        ))}
        {newest?.piece.ok === false && (
          <FailedTest
            check={newest.piece.id}
            files={edited.pieces.map(({ file }) => file)}
            {...{ project, right }}
            left={x0}
            want={newest.left}
            top={top.check + 14 + countOf(checkLines) * CHECK_LINE}
          />
        )}
        {checks.length === 0 && (
          <p className="tl-step-none" style={box(line.at(span.from), top.check + 14)}>
            {t("time.step.noChecks")}
          </p>
        )}

        <Row {...row} top={top.said} height={height.said}>
          {speakers.length > 0
            ? t("time.step.said", { agents: speakers.map((one) => agentName(one)).join(", ") })
            : t("time.step.said", { agents: step.agents.map((one) => agentName(one)).join(", ") })}
        </Row>
        {said.map((event, i) => {
          const { left, width, line } = words[i]!;
          const agent = agentOf(event.call);
          return (
            <blockquote
              key={event.id}
              className="tl-said"
              style={box(left, top.said + 14 + line * WORDS_LINE, width)}
            >
              <p data-tip-cut="">“{whole.get(event.id) ?? tc(event.text)}”</p>
              <footer>
                {speakers.length > 1 && agent && <AgentMark agent={agent} />}
                <Source kind="said" />
              </footer>
            </blockquote>
          );
        })}
      </div>
    </div>
  );
}
