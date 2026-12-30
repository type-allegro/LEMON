// How the plan changed (SPEC.md 7.6): what was added and dropped and why, the percentage from the start
// of the plan to the change, and what it does to the end.
import { useMemo } from "react";
import { agentsOf } from "../../lite/model.ts";
import { AgentMark, agentName, clockTime } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import type { ChangedStep, PlanChanged } from "../../scene/types.ts";
import { usePlan } from "../../state/data.ts";
import { useLoaded } from "../../state/loaded.ts";
import { usePlace, Where } from "../../where/index.ts";
import { endMoved, lineOf, moveOf, see, whyMoved } from "./news.ts";

const KIND = {
  added: "side.change.added",
  split: "side.change.split",
  dropped: "side.change.dropped",
  resized: "side.change.resized",
  moved: "side.change.moved",
} as const satisfies Record<ChangedStep["kind"], string>;

function What({ changed }: { changed: PlanChanged }) {
  const { at, added, dropped, altered } = changed;
  const all = [...added, ...dropped, ...altered];
  // The features it is about, and who said so.
  const feature = usePlan((plan) => {
    const ids = new Set(all.map(({ id }) => plan?.steps.find((step) => step.id === id)?.feature));
    const [only, ...more] = ids;
    return more.length > 0 ? null : (plan?.features.find(({ id }) => id === only)?.name ?? null);
  });
  const by = usePlan(
    (plan) => plan?.steps.find(({ reason }) => reason?.at === at)?.reason?.conversation ?? null,
  );
  const agent = by === null ? undefined : agentsOf([by])[0];
  return (
    <section className="cv-card">
      <div className="cv-who">
        {agent && <AgentMark agent={agent} size={17} named />}
        <span>
          {agent
            ? t("side.change.by", { agent: agentName(agent), at })
            : t("side.change.at", { at })}
        </span>
        <Where place={usePlace(by)} />
      </div>
      <h3>{feature === null ? t("side.change.several") : t("side.change.of", { feature })}</h3>
      <ul className="cv-changes">
        {all.map(({ id, kind, name, why }) => (
          <li key={id} data-kind={kind}>
            <em>{t(KIND[kind])}</em>
            <b>{name}</b>
            {why !== "" && <span>{why}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The measures of the line, as the reference draws it: the plan, two minutes more, and the times below. */
const LINE = { width: 250, height: 78, times: 22, after: 120_000 };

interface LineProps {
  changed: PlanChanged;
  percent: { before: number; after: number };
  label: string;
}

function Line({ changed, percent, label }: LineProps) {
  const id = usePlan((plan) => plan?.id ?? null);
  const created = usePlan((plan) => plan?.created ?? 0);
  // The scene asks for the same, so this is its answer.
  const { data } = useLoaded("plan.changes", id === null ? null : { plan: id });
  const { at } = changed;
  const points = useMemo(() => lineOf(data?.changes ?? [], at, percent), [data, at, percent]);
  const { width, height, times } = LINE;
  const x = (time: number) =>
    (Math.max(0, time - created) / Math.max(1, at - created + LINE.after)) * width;
  const y = (value: number) => height - (value / 100) * height;
  const [before, after] = points.slice(-2);
  if (!before || !after) return null;
  return (
    <svg
      className="cv-trend"
      width={width}
      height={height + times}
      viewBox={`0 0 ${width} ${height + times}`}
      role="img"
      aria-label={label}
    >
      <path className="cv-trend-ground" d={`M0 ${height}H${width}`} />
      <path
        className="cv-trend-way"
        d={`M${points.map(([time, value]) => `${x(time).toFixed(1)} ${y(value).toFixed(1)}`).join("L")}`}
      />
      <circle className="cv-trend-before" cx={x(before[0])} cy={y(before[1])} r="3.4" />
      <circle className="cv-trend-after" cx={x(after[0])} cy={y(after[1])} r="4.6" />
      <text className="cv-trend-value" x={x(before[0]) - 8} y={y(before[1]) - 4} textAnchor="end">
        {before[1]}%
      </text>
      <text x="0" y={height + 17}>
        {clockTime(created)}
      </text>
      <text x={width} y={height + 17} textAnchor="end">
        {clockTime(at)}
      </text>
    </svg>
  );
}

function Percent({ changed, line }: { changed: PlanChanged; line: boolean }) {
  const { percent } = changed;
  if (percent === null) return null;
  const heading = t(`side.percent.${moveOf(percent)}`, percent);
  const why = [whyMoved(changed), endMoved(changed)].filter((text) => text !== null);
  return (
    <section className="cv-card">
      <div className="cv-who">
        <span>{t("side.percent")}</span>
      </div>
      <h3>{heading}</h3>
      {line && <Line changed={changed} percent={percent} label={heading} />}
      {why.length > 0 && <p className="cv-why">{why.join(" ")}</p>}
    </section>
  );
}

/** `line` false leaves out the line: a narrow window has no room for it. */
export function Changed({ changed, line = true }: { changed: PlanChanged; line?: boolean }) {
  const plan = usePlan((plan) => plan?.id ?? null);
  return (
    <>
      <What changed={changed} />
      <Percent changed={changed} line={line} />
      <button
        type="button"
        className="cv-link cv-seen"
        onClick={() => plan !== null && see(plan, changed.at)}
      >
        {t("side.change.seen")}
      </button>
    </>
  );
}
