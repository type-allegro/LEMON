// `My turn` in the right column (SPEC.md 8.1): the cards of the requests, the change of the plan, what
// can be taken up again and the requests of other projects. With nothing to answer it says so, with
// the end of the plan and the steps that are being done.
import { useEffect, useMemo } from "react";
import type { AppRequest, Call } from "../../../shared/app.ts";
import type { PlanChanged } from "../../scene/types.ts";
import { names } from "../../base/names.ts";
import { Cut } from "../../base/Tooltip.tsx";
import { Cards } from "../../cards/index.tsx";
import { Since, useTitle } from "../../cards/parts.tsx";
import { Elsewhere, useGroup, type Pressed } from "../../cards/elsewhere.tsx";
import type { Tight } from "../../cards/use.ts";
import { AgentMark, agentName, clockTime, KitButton, Source } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useRecorded } from "../../pro/data/index.ts";
import { Controls } from "../../say/index.ts";
import { useScene } from "../../scene/use.ts";
import { openRequests, useData, usePlan } from "../../state/data.ts";
import type { Place } from "../../state/far.ts";
import { useJoins } from "../../state/joins.ts";
import { useView } from "../../state/view.ts";
import { isAway, useFrom, usePlace, Where, whereText } from "../../where/index.ts";
import { DoneCard, useApplied } from "../apply/Done.tsx";
import { useTimeline } from "../state.ts";
import { useWork } from "./data.ts";
import { filesFor, lastCheck } from "./files.ts";
import { useLocal } from "./local.ts";

const MINUTE = 60_000;
/** So long the card of a changed plan stands there when nobody says that they saw it. */
const CHANGED_MS = 5 * MINUTE;
/** So long it says that the files were brought back. */
const WENT_MS = 8000;

/** The requests of the project on screen, and the open ones of the others. */
export function useRequests(): { mine: readonly AppRequest[]; others: readonly AppRequest[] } {
  const project = useView((view) => view.project);
  const all = useData((data) => data.requests);
  return useMemo(
    () => ({
      mine: all.filter((request) => request.project === project),
      others: openRequests({ requests: all }).filter((request) => request.project !== project),
    }),
    [all, project],
  );
}

/** Shows a step at the right, and of the code the file it changed most. */
export function useStepOpener(): (step: string) => void {
  const { files, purpose } = useWork();
  return (step) => {
    const [file] = filesFor(files ?? [], new Set([step]), purpose);
    useTimeline.getState().set({ step, right: "step", ...(file !== undefined && { file }) });
  };
}

// ---- the plan changed --------------------------------------------------------------------------

/** The last change of the plan while it is news. */
export function useNews(): PlanChanged | null {
  const seen = useLocal((local) => local.seen);
  return useScene("events", (scene) => {
    const changed = scene?.changed;
    return changed && changed.at !== seen && scene.at - changed.at < CHANGED_MS ? changed : null;
  });
}

function countsText({ added, dropped, altered }: PlanChanged): string {
  const [count, gone] = [added.length, dropped.length];
  if (count > 0 && gone > 0) return t("time.changed.both", { count, dropped: gone });
  if (count > 0) return t("time.changed.added", { count });
  if (gone > 0) return t("time.changed.dropped", { count: gone });
  return t("time.changed.altered", { count: altered.length });
}

/** What became of the percentage and of the end. Null when neither is known. */
function numbersText({ percent, end }: PlanChanged): string | null {
  const [from, to] = [end.before, end.after].map((at) => at && clockTime(at));
  const isMoved = Boolean(from && to && from !== to);
  if (!percent) return isMoved ? t("time.changed.end.only", { from: from!, to: to! }) : null;
  const { before, after } = percent;
  const way = after < before ? "fell" : after > before ? "rose" : "even";
  const told = t(`time.changed.${way}`, { before, after });
  if (!from || !to) return told;
  return isMoved
    ? t("time.changed.end", { percent: told, from, to })
    : t("time.changed.end.even", { percent: told, to });
}

export function ChangeCard({ changed }: { changed: PlanChanged }) {
  const parts = [...changed.added, ...changed.dropped, ...changed.altered];
  const first = parts[0]?.id;
  const by = usePlan((plan) => plan?.steps.find(({ id }) => id === first)?.reason?.conversation);
  const call = useData((data) => data.calls.find(({ id }) => id === by));
  const place = usePlace(call?.id ?? null);
  const why = [...new Set(parts.map((part) => part.why.trim()))].filter((text) => text !== "");
  const numbers = numbersText(changed);
  return (
    <section className="tl-chg" aria-label={countsText(changed)}>
      <div className="tl-who">
        {call && <AgentMark agent={call.agent} size={16} />}
        <Cut>
          {call ? t("time.changed", { name: agentName(call.agent) }) : t("time.changed.nobody")}
        </Cut>
        <Where place={place} />
        <b>{clockTime(changed.at)}</b>
      </div>
      <h3>{countsText(changed)}</h3>
      {why.map((text) => (
        <p key={text}>{text}</p>
      ))}
      {numbers !== null && (
        <p className="tl-chg-nums">
          {numbers} <Source kind="estimate" />
        </p>
      )}
      <div className="tl-answers">
        <KitButton onClick={() => useTimeline.getState().set({ page: "drift" })}>
          {t("time.changed.why")}
        </KitButton>
        <button
          type="button"
          className="tl-linkb"
          onClick={() => useLocal.setState({ seen: changed.at })}
        >
          {t("time.changed.seen")}
        </button>
      </div>
    </section>
  );
}

// ---- what can be taken up again ----------------------------------------------------------------

interface Stopped {
  step: string;
  name: string;
  call: Call;
}

/** The steps that stand still because their conversation ended, the last one to end first. */
export function useStopped(): readonly Stopped[] {
  const steps = useScene("events", (scene) =>
    scene?.steps.flatMap(({ id, name, look, calls }) =>
      look === "stopped" ? [{ id, name, calls }] : [],
    ),
  );
  const calls = useData((data) => data.calls);
  return useMemo(() => {
    const ended = new Map(calls.flatMap((call) => (call.ended ? [[call.id, call] as const] : [])));
    return (steps ?? [])
      .flatMap(({ id, name, calls: own }): Stopped[] => {
        const call = own.findLast((one) => ended.has(one));
        return call === undefined ? [] : [{ step: id, name, call: ended.get(call)! }];
      })
      .sort((a, b) => b.call.ended!.at - a.call.ended!.at);
  }, [steps, calls]);
}

/**
 * How a conversation that ended goes on: LEMON takes it up, or a new one does, which is called where the
 * conversations of its project do not connect by themselves (`joins`). For one of a paired computer
 * that is on that computer, and nothing can be done while it is away.
 */
export function goesOnText({ session, reach }: Call, place: Place | null, joins: boolean): string {
  if (place && isAway(place)) return whereText(place);
  if (session !== null && reach.send !== "never") return t("time.ended.resume");
  if (place) return t("far.ended.call", { computer: place.name });
  return t(joins ? "time.ended.joins" : "time.ended.call");
}

/** A conversation that ended with a step open: how it goes on. It waits for no answer, so no yellow. */
export function EndedCard({ call }: { call: Call }) {
  const title = t("time.ended", { time: clockTime(call.ended!.at) });
  const place = usePlace(call.id);
  const joins = useJoins(call.project);
  return (
    <section className={names("tl-chg", isAway(place) && "where-off")} aria-label={title}>
      <div className="tl-who">
        <AgentMark agent={call.agent} size={16} />
        <Cut>{[agentName(call.agent, true), call.title].filter(Boolean).join(", ")}</Cut>
        <Where place={place} />
      </div>
      <h3>{title}</h3>
      <p>{goesOnText(call, place, joins)}</p>
      <div className="tl-answers">
        <Controls call={call} look="timeline" />
      </div>
    </section>
  );
}

function Fix({ name, call }: Stopped) {
  const place = usePlace(call.id);
  return (
    <div className={isAway(place) ? "where-off" : undefined}>
      <AgentMark agent={call.agent} size={14} />
      <Where place={place} />
      <Cut>{name}</Cut>
      <span className="tl-lst-end">
        <Controls call={call} look="timeline" small />
      </span>
    </div>
  );
}

/** The other steps that stand still, a line for each. */
export const Fixes = ({ stopped }: { stopped: readonly Stopped[] }) => (
  <div className="tl-lst">
    {stopped.map((one) => (
      <Fix key={one.step} {...one} />
    ))}
  </div>
);

// ---- nothing to answer -------------------------------------------------------------------------

function Quiet() {
  const open = useStepOpener();
  const events = useRecorded((recorded) => recorded.model.events);
  const shown = useScene("events", (scene) =>
    scene === null
      ? null
      : {
          // All of them, not a hundred that was rounded.
          isDone: scene.percent !== null && scene.percent.done === scene.percent.steps,
          steps: scene.percent?.steps ?? 0,
          end: scene.end?.at ?? null,
          doing: scene.steps.flatMap(({ id, name, look, now, agents }) =>
            look === "doing" ? [{ id, name, now, agent: agents.at(-1) ?? null }] : [],
          ),
        },
  );
  if (shown === null) return null;
  const { steps, end, doing } = shown;
  const isDone = shown.isDone && steps > 0;
  const check = isDone ? lastCheck(events, null) : null;
  const all = t("time.done.steps", { count: steps });
  return (
    <div className="tl-quiet">
      <h4>{t(isDone ? "time.done" : "time.quiet")}</h4>
      {isDone ? (
        <p>
          {check?.ok === true && check.tests
            ? t("time.done.checks", { steps: all, count: check.tests.passed })
            : all}
        </p>
      ) : (
        steps > 0 && (
          <p>
            {t("time.end")}{" "}
            {end === null ? (
              t("time.end.unknown")
            ) : (
              <>
                <b>{clockTime(end)}</b> <Source kind="estimate" />
              </>
            )}
          </p>
        )
      )}
      {doing.length > 0 && (
        <div className="tl-lst">
          {doing.map(({ id, name, now, agent }) => (
            <button key={id} type="button" onClick={() => open(id)}>
              {agent && <AgentMark agent={agent} size={14} />}
              <Cut>{name}</Cut>
              {now !== null && <em data-tip-cut="">{now}</em>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- the requests of other projects ------------------------------------------------------------

/** The line of a request of another project. The narrow window draws the same. */
export function OtherLine({
  request,
  line: { press, ref },
}: {
  request: AppRequest;
  line: Pressed;
}) {
  const title = useTitle(request);
  const { isThere, place } = useFrom(request);
  const inside = (
    <>
      <AgentMark agent={request.agent} size={16} named />
      {/* The heading above says it where the whole project is there. */}
      {!isThere && <Where place={place} />}
      <Cut>{title}</Cut>
      <em>
        <Since at={request.at} look="canvas" />
      </em>
    </>
  );
  if (press === null) return <div className="where-off">{inside}</div>;
  return (
    <button ref={ref} type="button" onClick={press}>
      {inside}
    </button>
  );
}

function OtherProject({ requests }: { requests: readonly AppRequest[] }) {
  const { from, why } = useGroup(requests);
  const label = from.isThere ? from.name : t("card.from", { project: from.name });
  return (
    <section className="tl-other" aria-label={label}>
      <h4 className="tl-h4">{from.isThere ? <Cut className="cd-from">{label}</Cut> : label}</h4>
      {why !== null && <p className="tl-pn">{why}</p>}
      <div className="tl-lst">
        {requests.map((request) => (
          <Elsewhere key={request.id} request={request} look="timeline">
            {(line) => <OtherLine {...{ request, line }} />}
          </Elsewhere>
        ))}
      </div>
    </section>
  );
}

const Others = ({ requests }: { requests: readonly AppRequest[] }) =>
  [...new Set(requests.map(({ project }) => project))].map((project) => (
    <OtherProject
      key={project}
      requests={requests.filter((request) => request.project === project)}
    />
  ));

// ---- the column --------------------------------------------------------------------------------

/** The files are as they were at a moment: said until it is no news. */
export function Went() {
  const went = useLocal((local) => local.went);
  useEffect(() => {
    if (went === null) return;
    const timer = setTimeout(() => useLocal.setState({ went: null }), WENT_MS);
    return () => clearTimeout(timer);
  }, [went]);
  if (went === null) return null;
  return <p className="tl-pn">{t("time.past.went", { time: clockTime(went) })}</p>;
}

/** Of what stands still the conversation that ended last has the card, each other step a line. */
export function useStood(): { ended: Stopped | null; rest: readonly Stopped[] } {
  const stopped = useStopped();
  const [ended = null] = stopped;
  return { ended, rest: stopped.filter(({ call }) => call.id !== ended?.call.id) };
}

export function Turn({ tight }: { tight: Tight | null }) {
  const { mine: all, others } = useRequests();
  const { applied, isSaid } = useApplied();
  // The card of what was applied says it in the place of its request.
  const mine = all.filter(({ id }) => !isSaid(id));
  const isAsked = mine.some(({ state }) => state === "open");
  const changed = useNews();
  const { ended, rest } = useStood();
  const isQuiet = mine.length === 0 && changed === null && !ended && applied.length === 0;
  return (
    <>
      <Went />
      {applied.map((done, i) => (
        <DoneCard key={done.run} done={done} isMain={i === 0 && !isAsked} />
      ))}
      {mine.length > 0 && <Cards requests={mine} look="timeline" tight={tight} />}
      {changed && <ChangeCard changed={changed} />}
      {ended && <EndedCard call={ended.call} />}
      {isQuiet && <Quiet />}
      {rest.length > 0 && <Fixes stopped={rest} />}
      <Others requests={others} />
    </>
  );
}
