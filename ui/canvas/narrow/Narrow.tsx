// The canvas in a window narrower than 720 (docs/canvas-timeline.md section 12, SPEC.md chapter 12): how far
// the plan is, what else is to be known, the features one below the other, and the requests in a sheet
// from below.
import { names, Region } from "../../base/index.ts";
import { AgentMark, Source } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { Marks } from "../../say/index.ts";
import type { Scene } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { useProject } from "../../state/data.ts";
import { Empty, useEmpty } from "../board/Empty.tsx";
import { GoOn } from "../board/Pills.tsx";
import { Talk } from "../say/Talk.tsx";
import { Changed } from "../side/Changed.tsx";
import { NEWS_MS, useSeenUntil } from "../side/news.ts";
import { lastHeard, useAway } from "../side/heard.ts";
import { Others } from "../side/Others.tsx";
import { Trouble } from "../side/Trouble.tsx";
import { useBeside } from "../side/use.ts";
import { useCanvas } from "../state.ts";
import { Feature, waited } from "./Feature.tsx";
import { Row } from "./Row.tsx";
import { Sheet } from "./Sheet.tsx";
import "../../kit/tokens.css";
import "../side/side.css";
import "./narrow.css";

/** What stands beside the percentage of the plan. */
function saidOf({ at, plan, percent }: Scene, seen: number): string | null {
  if (!plan || !percent) return null;
  const { value, steps, done, was, undone } = percent;
  if (plan.state === "proposed") return t("narrow.notStarted");
  const isNews = was !== null && was.at > seen && at - was.at < NEWS_MS;
  if (isNews && value !== null && value < was.value)
    return undone > 0
      ? t("canvas.percent.undone", { value: was.value, count: undone })
      : t("narrow.fell", { before: was.value });
  return t("narrow.steps", { count: steps, done });
}

function Percent() {
  const seen = useSeenUntil();
  const away = useAway();
  const percent = useScene("waits", (scene) => scene?.percent ?? null);
  const said = useScene("waits", (scene) => scene && saidOf(scene, seen));
  if (!percent || percent.value === null) return null;
  const isDone = percent.steps > 0 && percent.done === percent.steps;
  return (
    <div className="cv-far">
      <b>
        {percent.value}
        <i>%</i>
      </b>
      <p>
        <em>{t(isDone ? "narrow.done" : "kit.source.estimate")}</em>
        <span>{away ? t("narrow.asOf", { at: lastHeard() }) : said}</span>
      </p>
    </div>
  );
}

/** The block at the end of the plan: the project, and about when it is done. */
function End() {
  const name = useProject()?.name;
  const end = useScene("waits", (scene) => scene?.end ?? null);
  // Work in copies asks at the end whether it may be applied. The view of it has the answer.
  const asked = useScene(
    "waits",
    (scene) => scene?.requests.find(({ request }) => request?.kind === "apply") ?? null,
  );
  if (!end || name === undefined) return null;
  if (asked)
    return (
      <Row
        look="waiting"
        name={name}
        about={waited(asked.minutes)}
        number={asked.number}
        onPress={() => useCanvas.getState().set({ page: { kind: "apply", request: asked.id } })}
      />
    );
  if (end.at === null) return <Row look="todo" name={name} about={t("side.step.unknown")} />;
  if (!end.estimate)
    return <Row look="done" name={name} about={t("narrow.ended", { at: end.at })} />;
  return (
    <Row
      look="todo"
      name={name}
      about={
        <>
          {t("side.step.ends", { at: end.at })} <Source kind="estimate" />
        </>
      }
    />
  );
}

export function Narrow() {
  useLanguage();
  const { mine, others, away, ended, changed } = useBeside();
  const features = useScene("waits", (scene) => scene?.features ?? null);
  const steps = useScene("waits", (scene) => scene?.steps ?? null);
  const isUp = useCanvas((chosen) => chosen.sheet) && mine.length > 0;
  const empty = useEmpty();
  return (
    <>
      <Region label={t("narrow.plan")} className={names("cv-list", isUp && "cv-list-short")}>
        <Percent />
        {others.length > 0 && (
          <div className="cv-list-others">
            <Others requests={others} />
          </div>
        )}
        <Trouble away={away} ended={ended} className="cv-list-part" />
        {changed && (
          <div className="cv-list-part">
            <Changed changed={changed} line={false} />
          </div>
        )}
        {empty && <Empty isCalled={empty.isCalled} />}
        {features?.map((feature) => (
          <Feature key={feature.id} feature={feature} steps={steps ?? []} />
        ))}
        <End />
      </Region>
      {mine.length > 0 && <Sheet mine={mine} />}
      <Talk place={null}>
        {(call, message) =>
          call &&
          !isUp && (
            <div
              className={names(
                "cv-pill cv-follow cv-pill-low",
                // Two buttons and the one of the requests do not fit beside each other.
                call.state === "ended" && mine.length > 0 && "cv-pill-above",
              )}
            >
              <AgentMark agent={call.agent} size={16} />
              {/* The way back to the requests stands beside it. */}
              {mine.length === 0 && <Marks call={call} />}
              {call.origin === "called" && <GoOn key={call.id} call={call} />}
              {message}
            </div>
          )
        }
      </Talk>
    </>
  );
}
