// The day of all projects (SPEC.md 8.13, docs/canvas-timeline.md section 13): each project with the
// rows of the conversations that worked today, and what waits there for the person.
import { useId, useMemo, useState, type CSSProperties } from "react";
import type { AppRequest } from "../../../shared/app.ts";
import { duration, useNow } from "../../base/now.ts";
import { Cut, tip } from "../../base/Tooltip.tsx";
import { names } from "../../base/names.ts";
import { AgentMark, clockTime, KitButton, KitIcon } from "../../kit/index.ts";
import { useNarrowWindow } from "../../kit/narrow.ts";
import { t, tc } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useSize } from "../../lite/work.ts";
import { currentMoment, useTicks } from "../../pro/timeline/moment.ts";
import { openRequests, useData } from "../../state/data.ts";
import { useHostReady } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { Foot } from "../Foot.tsx";
import { useTimeline } from "../state.ts";
import { dayOf, isOfToday, type Day as Today, type DayProject, type DayRow } from "./today.ts";
import { layoutOf, type BandPlace, type ClipPlace, type Layout, type RowPlace } from "./layout.ts";
import { useWidthOf } from "./letters.ts";
import { nameOf } from "./name.ts";
import { usePlans } from "./plans.ts";
import "./day.css";

const MINUTE = 60_000;

/** Leaves the day for the timeline of a project, with the request that is to be answered there. */
function goTo(project: string, request?: string): void {
  useView.getState().showProject(project, request);
  // A project that is on screen already changes nothing by itself.
  useTimeline.getState().set({ page: null });
}

/** The day as it stands now; null until the host told of it. */
function useToday(): Today | null {
  const state = useData((data) => data.state);
  const projects = useData((data) => data.projects);
  const calls = useData((data) => data.calls);
  const requests = useData(openRequests);
  const now = currentMoment();
  const asked = projects.flatMap(({ id }) =>
    calls.some((call) => call.project === id && isOfToday(call, now)) ? [id] : [],
  );
  const plans = usePlans(asked);
  // The order of the menu of the projects: the newest call first.
  const newest = useMemo(() => projects.toSorted((a, b) => b.called - a.called), [projects]);
  if (state === "loading" || plans === null) return null;
  return dayOf({ projects: newest, calls, requests, plans, now });
}

function Clip({
  row,
  name,
  place,
  height,
}: {
  row: DayRow;
  name: string;
  place: ClipPlace;
  height: number;
}) {
  const widthOf = useWidthOf();
  const shown = nameOf(name, place.width, height >= 40, widthOf);
  const isTwo = shown?.lines.length === 2;
  return (
    <span
      className={names("tl-day-clip", `kit-of-${row.call.agent}`)}
      style={{ ...place, height }}
      {...(shown ? {} : tip(name))}
    >
      {shown ? (
        <span className={names("tl-day-name", isTwo && "tl-day-two")}>
          {shown.mark && <AgentMark agent={row.call.agent} size={13} mono named />}
          {shown.isCut ? (
            <Cut>{name}</Cut>
          ) : (
            <span>
              {shown.lines[0]}
              {isTwo && (
                <>
                  {" "}
                  <br />
                  {shown.lines[1]}
                </>
              )}
            </span>
          )}
        </span>
      ) : (
        <span className="ui-unseen">{name}</span>
      )}
    </span>
  );
}

function Row({ row, place, height }: { row: DayRow; place: RowPlace; height: number }) {
  return (
    <span className="tl-day-row" style={{ top: place.top }}>
      {row.clips.map((clip, i) => (
        <Clip key={clip.from} row={row} name={clip.name} place={place.clips[i]!} height={height} />
      ))}
      {place.wait && <span className="tl-day-clip tl-day-wait" style={{ ...place.wait, height }} />}
    </span>
  );
}

/** How long a request has waited, as its card says it. */
function Stopped({ at }: { at: number }) {
  const isReady = useHostReady();
  const time = useNow((clock) => {
    const waited = (isReady ? clock : currentMoment()) - at;
    return waited < MINUTE ? t("card.now") : t("card.since", { time: duration(waited) });
  });
  return <>{t("time.day.paused", { time })}</>;
}

/** Another project: its oldest request, the step that stands still, and since when. */
function Asked({
  request,
  plan,
  id,
}: {
  request: AppRequest;
  plan: DayProject["plan"];
  id: string;
}) {
  const step = plan?.steps.find((one) => one.id === request.step)?.name;
  return (
    <>
      <b id={id}>
        <Cut>{tc(request.title)}</Cut>
      </b>
      <span className="tl-day-since">
        {step !== undefined && <Cut className="tl-day-comma">{step}</Cut>}
        <span>
          {step !== undefined && " "}
          <Stopped at={request.at} />
        </span>
      </span>
    </>
  );
}

interface BandProps {
  shown: DayProject;
  place: BandPlace;
  layout: Layout;
  isHere: boolean;
}

function Band({ shown, place, layout, isHere }: BandProps) {
  const id = useId();
  const isReady = useHostReady();
  const { project, plan, rows, requests } = shown;
  const { waits, now, scale, row } = layout;
  const [oldest] = requests;
  const count = t("time.day.requests", { count: requests.length });
  /** Below the name the words need the width of the names, right of now what is left there. */
  const beside: CSSProperties =
    waits === "right"
      ? { left: now + 14, top: place.y, width: Math.min(180, scale.x + scale.width - now - 14) }
      : { left: 24, top: place.y + 56, width: scale.x - 40 };
  const inBand = (style: CSSProperties & { left: number; top: number }): CSSProperties => ({
    ...style,
    left: style.left - place.left,
    top: style.top - place.top,
  });
  const { left, top, width, height } = place;
  return (
    <>
      <button
        type="button"
        className={names("tl-day-band", isHere && "tl-day-here")}
        style={{ left, top, width, height }}
        aria-current={isHere || undefined}
        onClick={() => goTo(project.id)}
      >
        <span
          className="tl-day-project"
          style={
            waits === "end"
              ? undefined
              : inBand({ left: 24, top: place.y, width: scale.x - 40, height: 62 })
          }
        >
          <b>
            <Cut>{project.name}</Cut>
            {/* Two projects with one name are told apart by the folder above. */}
            {project.above !== null && <Cut className="tl-day-above">{project.above}</Cut>}
          </b>{" "}
          {plan && (
            <span className="tl-day-plan">
              <Cut className="tl-day-comma">{plan.title}</Cut>
              <span> {plan.percent.value}%</span>
            </span>
          )}
          {waits === "end" && oldest && <em>{count}</em>}
        </span>{" "}
        <span
          className="tl-day-rows"
          style={inBand({ left: 0, top: 0, width: scale.x + scale.width })}
        >
          {rows.map((one, i) => (
            <Row key={one.call.id} row={one} place={place.rows[i]!} height={row} />
          ))}
        </span>{" "}
        {waits === "right" && (isHere || oldest) && (
          <span className="tl-day-note" style={inBand(beside as { left: number; top: number })}>
            {isHere ? (
              <>
                <b>{oldest ? count : t("time.day.none")}</b>{" "}
                <span className="tl-day-since">{t("time.day.here")}</span>
              </>
            ) : (
              oldest && <Asked request={oldest} plan={plan} id={id} />
            )}
          </span>
        )}
        {waits === "below" && oldest && (
          <span className="tl-day-note" style={inBand(beside as { left: number; top: number })}>
            <b id={id}>{count}</b>
          </span>
        )}
      </button>
      {waits !== "end" && !isHere && oldest && (
        <KitButton
          kind="yellow"
          small
          className="tl-day-answer"
          style={{ left: beside.left, top: place.y + (waits === "right" ? 49 : 80) }}
          off={!isReady}
          aria-describedby={id}
          onClick={() => goTo(project.id, oldest.id)}
        >
          {t("time.day.answer")}
        </KitButton>
      )}
    </>
  );
}

/** How many projects, conversations and requests the day has. */
function Sums({ projects, left }: { projects: readonly DayProject[]; left: number }) {
  const sum = (of: (one: DayProject) => number) => projects.reduce((all, one) => all + of(one), 0);
  const counts = [
    ["time.day.projects", projects.length],
    ["time.day.agents", sum(({ rows }) => rows.length)],
    ["time.day.waiting", sum(({ requests }) => requests.length)],
  ] as const;
  return (
    <dl className="tl-day-sums" style={{ left }}>
      {counts.map(([label, count]) => (
        <div key={label}>
          <dt>{t(label)}</dt>
          <dd>{t("time.day.count", { count })}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The hours and the line of now, behind and before the clips. */
function Hours({ layout: { hours, lines, ruler } }: { layout: Layout }) {
  return (
    <div className="tl-day-hours" aria-hidden="true">
      {hours.map(({ at, x, isNamed }, i) => (
        <div key={at}>
          <i style={{ left: x, ...lines }} />
          {isNamed && (
            <span className={names(i === 0 && "tl-day-first")} style={{ left: x, top: ruler + 2 }}>
              {new Date(at).getHours()}:00
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function Shown({ day, width, height }: { day: Today; width: number; height: number }) {
  const isNarrow = useNarrowWindow();
  const here = useView((view) => view.project);
  const layout = layoutOf(day, { width, height, isNarrow, here });
  const isAtWork = day.projects.some(({ rows }) =>
    rows.some(({ call }) => call.state === "working"),
  );
  useTicks(MINUTE / layout.scale.perMinute, false, isAtWork);
  // The label of now stays whole at the edges.
  const label = Math.min(Math.max(layout.now, 36), width - 36) - layout.now;
  return (
    <>
      {!isNarrow && <Sums projects={day.projects} left={layout.scale.x} />}
      <Hours layout={layout} />
      {day.projects.map((shown, i) => (
        <Band
          key={shown.project.id}
          shown={shown}
          place={layout.bands[i]!}
          layout={layout}
          isHere={shown.project.id === here}
        />
      ))}
      <div className="tl-day-now" style={{ left: layout.now, ...layout.lines }}>
        <time dateTime={new Date(day.now).toISOString()} style={{ marginLeft: label }}>
          {clockTime(day.now)}
        </time>
      </div>
      <div style={{ height: layout.end - 14 }} />
      {!isNarrow && <p className="tl-day-text">{t("time.day.text")}</p>}
    </>
  );
}

export function Day() {
  useLanguage();
  const isNarrow = useNarrowWindow();
  const isReady = useHostReady();
  const [view, setView] = useState<HTMLElement | null>(null);
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const day = useToday();
  const height = useSize(view)?.height;
  // Without the scroll bar, which takes its width from the place.
  const width = useSize(place)?.width;
  return (
    <>
      <section ref={setView} className="tl-day" aria-label={t("time.day.title")}>
        <div ref={setPlace} className={names("tl-day-place", isNarrow && "tl-day-narrow")}>
          {!isNarrow && <h1>{t("time.day.title")}</h1>}
          {day && height !== undefined && width !== undefined && (
            <Shown day={day} width={width} height={height} />
          )}
        </div>
      </section>
      <Foot
        end={
          isReady ? undefined : (
            <span className="tl-day-away" role="status">
              <KitIcon name="unplug" size={15} />
              {t("time.day.away", { time: clockTime(currentMoment()) })}
            </span>
          )
        }
      >
        {!isNarrow && <b>{t("time.day.press")}</b>}
      </Foot>
    </>
  );
}
