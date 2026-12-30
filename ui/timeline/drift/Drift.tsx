// Why the end moved (docs/canvas-timeline.md sections 4 and 13, SPEC.md 8.12): the way of the end as a
// line of steps over the time of the plan, at each move its cause, below the line the times in which
// the person was asked, and what each cause took in all.
import { useMemo, useState, type CSSProperties } from "react";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { clockTime, minutesCount } from "../../kit/index.ts";
import { useNarrowWindow } from "../../kit/narrow.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useSize } from "../../lite/work.ts";
import { useRecorded } from "../../pro/data/index.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";
import type { Drift as Moved } from "../../scene/drift.ts";
import { MINUTE } from "../../scene/forecast.ts";
import { waitsOf } from "../../scene/then.ts";
import type { Scene } from "../../scene/types.ts";
import { useDrift, usePastScene, useScene } from "../../scene/use.ts";
import { useData } from "../../state/data.ts";
import { useView } from "../../state/view.ts";
import { Foot } from "../Foot.tsx";
import { scale, tick } from "../scale.ts";
import { useTimeline } from "../state.ts";
import { Following, Gone } from "../step/Following.tsx";
import { useFonts, widthOf } from "../step/letters.ts";
import { marksOf } from "../step/marks.ts";
import { Ruler } from "../step/Ruler.tsx";
import {
  besideOf,
  boxesOf,
  boxOf,
  endOf,
  placesOf,
  RADIUS,
  TALL,
  type Box,
  type Placed,
  type Spot,
} from "./place.ts";
import {
  bandsOf,
  endsIn,
  endsOf,
  isAsPlanned,
  minutesOf,
  stepOf,
  sumsOf,
  wayOf,
  type Band,
  type Way,
} from "./way.ts";
import "./drift.css";

/** The two lines of a text, as drift.css draws them. */
const TITLE = { font: "600 17px", family: "text", spacing: -0.34 } as const;
const ABOUT = { font: "400 15px", family: "text" } as const;
const CORNER = 4;
/** A shorter wait has no text of its own. */
const TOLD_MS = 0.8 * MINUTE;
/** The line goes on for so long after now. */
const AFTER_MS = 1.6 * MINUTE;

interface Text {
  title: string;
  about: string;
}

const widthOfText = ({ title, about }: Text): number =>
  Math.max(widthOf(title, TITLE), widthOf(about, ABOUT)) + 4;

/** The line with its corners rounded. */
export function pathOf(line: readonly Spot[]): string {
  return line
    .map(([x, y], i) => {
      const before = line[i - 1];
      const after = line[i + 1];
      if (!before) return `M${x} ${y}`;
      if (!after) return `L${x} ${y}`;
      const back = Math.hypot(x - before[0], y - before[1]);
      const on = Math.hypot(after[0] - x, after[1] - y);
      const round = Math.min(CORNER, back / 2, on / 2);
      if (round < 0.5) return `L${x} ${y}`;
      const near = ([toX, toY]: Spot, far: number) =>
        `${(x + ((toX - x) * round) / far).toFixed(1)} ${(y + ((toY - y) * round) / far).toFixed(1)}`;
      return `L${near(before, back)}Q${x} ${y} ${near(after, on)}`;
    })
    .join("");
}

// ---- the picture ----------------------------------------------------------------------------

const Said = ({ text, place }: { text: Text; place: Placed }) => (
  <div
    className={names("tl-drift-text", place.before && "tl-drift-text-before")}
    style={{ left: place.left, top: place.top, width: place.width, height: TALL }}
  >
    <h3>{text.title}</h3>
    <p>{text.about}</p>
  </div>
);

interface PictureProps {
  way: Way;
  bands: readonly Band[];
  /** Of each circle, in its order. */
  texts: readonly Text[];
  /** What stands where the line ends because the plan has no end now. */
  unknown: Text | null;
  /** To when the way is known. The line goes on a little after it. */
  until: number;
  width: number;
  height: number;
  narrow: boolean;
  /** Below the title. */
  top: number;
}

/** Where everything stands, worked out before it is drawn. */
function laidOut(props: PictureProps) {
  const { way, bands, texts, unknown, until, width, height, narrow, top } = props;
  const x = narrow ? 62 : width < 1180 ? 150 : 214;
  const begin = way.turns[0]!.point.at;
  const time = scale(x, width - x - (narrow ? 16 : 76), begin - MINUTE, until + 2 * MINUTE);
  const { from, to } = endsOf(way);
  const perMs = (height - top - (narrow ? 60 : 30)) / (to - from);
  const yOf = (end: number) => height - (end - from) * perMs;
  const lines = way.lines.map((line) => line.map(({ at, end }): Spot => [time.at(at), yOf(end)]));
  const spans = bands.map((band): Box => {
    const left = time.at(band.from);
    const above = yOf(Math.max(...endsIn(way, band.from, band.to).map(({ end }) => end)));
    return {
      ...{ left, top: above, height: height + 30 - above },
      width: Math.max(3, time.at(band.to) - left),
    };
  });
  // A span lies below the line, also where the line moved in it.
  const cuts = bands.map((band, i) => {
    const { left, top, height } = spans[i]!;
    const line = endsIn(way, band.from, band.to).map(
      ({ at, end }) => `${time.at(at) - left}px ${yOf(end) - top}px`,
    );
    return `polygon(0 ${height}px, ${line.join(", ")}, 100% ${height}px)`;
  });
  const circles = way.turns.map(({ point }) => ({ x: time.at(point.at), y: yOf(point.end) }));
  const room: Box = {
    left: narrow ? 4 : x - 20,
    top: top - 30,
    width: width - 6 - (narrow ? 4 : x - 20),
    height: height + 30 - (top - 30),
  };
  const taken = [...lines.flatMap(boxesOf), ...circles.map(boxOf), ...spans];
  const places = placesOf(
    circles.map((circle, i) => ({ ...circle, width: widthOfText(texts[i]!) })),
    taken,
    room,
  );
  const placed = places.filter((place) => place !== null);
  // The way ends where the plan lost its end: the text stands at that place.
  const [x1, y1] = lines.at(-1)!.at(-1)!;
  const lost = unknown && {
    text: unknown,
    place: endOf({ x: x1, y: y1, width: widthOfText(unknown) }, taken, placed, room),
  };
  if (lost?.place) placed.push(lost.place);
  const asked = bands.map((band, i) => {
    if (band.to - band.from < TOLD_MS) return null;
    const minutes = minutesCount(minutesOf(band.to - band.from));
    const text = {
      title: t("time.page.waits"),
      about: t("time.drift.requests", { count: band.requests, minutes }),
    };
    const others = [...taken.filter((box) => box !== spans[i]), ...placed];
    const place = besideOf(spans[i]!, widthOfText(text), height - 26, others, room);
    if (place) placed.push(place);
    return place && { text, place };
  });
  return { x, time, from, to, perMs, yOf, lines, spans, cuts, circles, places, asked, lost };
}

function Picture({ laid, props }: { laid: ReturnType<typeof laidOut>; props: PictureProps }) {
  const { texts, width, height, narrow } = props;
  const { x, time, from, to, perMs, yOf, lines, spans, cuts, circles, places, asked, lost } = laid;
  const levels = marksOf(from, to, stepOf(perMs * MINUTE));
  const highest = levels.at(-1);
  const at = (left: number, top: number): CSSProperties => ({ left, top });
  return (
    <div className="tl-drift-picture" style={{ height: height + 72 }}>
      {levels.map((level) => (
        <i
          key={level}
          className="tl-step-line"
          style={{ ...at(x, yOf(level)), width: time.width }}
        />
      ))}
      {levels.map((level) => (
        <span
          key={level}
          className="tl-drift-level"
          style={at(x - (narrow ? 54 : 66), yOf(level) - 10)}
        >
          {clockTime(level)}
        </span>
      ))}
      {!narrow && highest !== undefined && (
        <span className="tl-drift-axis" style={at(24, yOf(highest) - (x < 214 ? 56 : 11))}>
          {t("time.drift.axis")}
        </span>
      )}
      {spans.map((span, i) => (
        <div
          key={i}
          className="tl-drift-asked"
          style={{ ...span, clipPath: cuts[i] }}
          {...tip(t("time.page.waits"))}
        />
      ))}
      <svg width={width} height={height + 40} aria-hidden="true">
        {lines.map((line, i) => (
          <path key={i} className="tl-drift-line" d={pathOf(line)} />
        ))}
        {circles.map((circle, i) => (
          <circle key={i} className="tl-drift-turn" cx={circle.x} cy={circle.y} r={RADIUS} />
        ))}
      </svg>
      {places.map((place, i) => place && <Said key={i} text={texts[i]!} place={place} />)}
      {asked.map((one, i) => one && <Said key={i} {...one} />)}
      {lost?.place && <Said text={lost.text} place={lost.place} />}
      <Ruler scale={time} top={height + 34} minutes={tick(time.perMinute, narrow ? 100 : 200)} />
    </div>
  );
}

// ---- what stands below it -------------------------------------------------------------------

function Sums({ drift, children }: { drift: Moved; children?: React.ReactNode }) {
  const { waited, pushed, later, earlier } = sumsOf(drift);
  const one = (key: string, name: string, by: number, more?: string) => (
    <div key={key}>
      <dt>{name}</dt>
      <dd>{minutesCount(minutesOf(by))}</dd>
      {more !== undefined && <dd>{more}</dd>}
    </div>
  );
  return (
    <div className="tl-drift-sums">
      <dl className="tl-sums">
        {waited > 0 &&
          one(
            "waited",
            t("time.drift.waited"),
            waited,
            pushed > 0
              ? t("time.drift.pushed", { count: minutesOf(pushed) })
              : t("time.drift.unchanged"),
          )}
        {later.map(({ cause, by }) =>
          one(cause, t(cause === "plan" ? "time.drift.more" : `time.drift.cause.${cause}`), by),
        )}
        {earlier > 0 && one("earlier", t("time.drift.cause.faster"), earlier)}
      </dl>
      {children}
    </div>
  );
}

const List = ({ rows }: { rows: readonly { at: number; text: Text }[] }) => (
  <ul className="tl-drift-list">
    {rows.map(({ at, text }, i) => (
      <li key={i}>
        <span>{clockTime(at)}</span>
        <p>
          <b>{text.title}</b>
          {text.about}
        </p>
      </li>
    ))}
  </ul>
);

// ---- all of it ------------------------------------------------------------------------------

/** What the view needs of the scene: the names of the steps, and why the plan has no end. */
interface Known {
  names: Readonly<Record<string, string>>;
  none: { step: string | null; since: number | null } | null;
  /** When the plan was over, null while it goes on. */
  over: number | null;
}

function knownIn(scene: Scene | null): Known | null {
  if (!scene) return null;
  const { steps, end } = scene;
  const step = steps.find(({ id }) => id === end?.none?.step);
  return {
    names: Object.fromEntries(steps.map(({ id, name }) => [id, name])),
    none: end?.none
      ? {
          step: step?.name ?? null,
          since: end.none.why === "stopped" ? (step?.since ?? null) : null,
        }
      : null,
    over: end && !end.estimate ? end.at : null,
  };
}

/** Why there is no end: the step that stands still and since when, where that is known. */
function unknownText({ none }: Known): Text {
  const { step = null, since = null } = none ?? {};
  const stopped = since === null ? null : t("time.step.stoppedAt", { time: clockTime(since) });
  return {
    title: t("time.drift.unknown"),
    about: [step, stopped].filter((part) => part !== null).join(", "),
  };
}

function Moves({ drift, way, known }: { drift: Moved; way: Way; known: Known }) {
  useFonts();
  const at = useTimeline((chosen) => chosen.at);
  const narrow = useNarrowWindow();
  const project = useView((view) => view.project);
  const all = useData((data) => data.calls);
  const events = useRecorded((recorded) => recorded.model.events);
  const waits = useMemo(
    () => waitsOf({ events, calls: all.filter((call) => call.project === project) }),
    [events, all, project],
  );
  const begin = way.turns[0]!.point.at;
  const steps = usePastScene(begin, (scene) => scene?.percent?.steps ?? null);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const size = useSize(element);

  // The first and last names are those of now: a step may have come into the plan since.
  const texts = way.turns.map(({ point, move }): Text => {
    const time = clockTime(point.end);
    if (!move)
      return {
        title: t("time.drift.first"),
        about: steps === null ? time : t("time.drift.steps", { count: steps, time }),
      };
    const minutes = minutesCount(minutesOf(move.by));
    const step = move.step === null ? undefined : known.names[move.step];
    return {
      title: t(`time.drift.cause.${move.cause}`),
      about: step === undefined ? minutes : t("time.drift.by", { step, minutes }),
    };
  });
  const { first, last } = drift;
  const isLost = last === null;
  const until = lastOf(drift, known, at);
  // The view ends at the bar, and what stands below the line has its room above it.
  const top = narrow ? 120 : 106;
  const height = size && Math.max(narrow ? 420 : 376, size.height - 160);
  const unknown = isLost ? unknownText(known) : null;
  const props = height !== null && {
    ...{ way, texts, narrow, top, height, until },
    bands: bandsOf(waits, begin, until),
    unknown,
    width: element?.clientWidth ?? size!.width,
  };
  const laid = props && laidOut(props);
  const isListed =
    narrow || (laid && (laid.places.includes(null) || (laid.lost !== null && !laid.lost.place)));
  // Every cause, and where the plan lost its end.
  const rows = drift.moves.map(({ to }, i) => ({ at: to, text: texts[i + 1]! }));
  if (unknown) rows.push({ at: way.lines.at(-1)!.at(-1)!.at, text: unknown });
  return (
    <main className="tl-drift" data-narrow={narrow || undefined} ref={setElement}>
      <h2 className="tl-drift-title">
        {isLost
          ? t("time.drift.unknown")
          : isAsPlanned(drift)
            ? t("time.drift.asPlanned")
            : t("time.drift.why", { from: clockTime(first!), to: clockTime(last) })}
      </h2>
      {props && laid && (
        <>
          <Picture laid={laid} props={props} />
          <div className="tl-drift-below" style={narrow ? undefined : { paddingLeft: laid.x }}>
            <Sums drift={drift}>{!narrow && <p>{t("time.drift.estimate")}</p>}</Sums>
            {isListed && <List rows={rows} />}
          </div>
        </>
      )}
    </main>
  );
}

/** To when the way is drawn: to the moment that is looked at, or to the end of a plan that is over. */
function lastOf({ moves }: Moved, { over }: Known, at: number | null): number {
  const now = at ?? currentMoment();
  return over === null ? now : Math.min(now, Math.max(over, moves.at(-1)?.to ?? over));
}

export function Drift() {
  useLanguage();
  const at = useTimeline((chosen) => chosen.at);
  const drift = useDrift(at);
  const present = useScene("events", knownIn);
  const past = usePastScene(at, knownIn);
  const seen = at === null ? present : past;
  if (!drift || !present || !seen) return null;
  // A step has its name at an earlier moment too, also one that came later.
  const known = { ...seen, names: present.names };
  const until = lastOf(drift, known, at);
  const way = wayOf(drift, until + (known.over === null ? AFTER_MS : 0));
  return (
    <>
      {way && drift.ends.length > 1 ? (
        <Moves drift={drift} way={way} known={known} />
      ) : (
        <Gone about={way || !known.none ? undefined : unknownText(known).about}>
          {t(way || !known.none ? "time.drift.notYet" : "time.drift.unknown")}
        </Gone>
      )}
      <Foot>
        <Following />
      </Foot>
    </>
  );
}
