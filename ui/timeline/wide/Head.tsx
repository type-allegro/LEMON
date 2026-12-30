// The upper left of the large timeline (SPEC.md 8.3): the percentage with what there is to say of it,
// and when the plan ends. At an earlier moment both are those of then. Each is read as one sentence.
import { useId, type Ref } from "react";
import { names } from "../../base/names.ts";
import { clockTime, Source } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";
import type { Scene } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { useHostReady } from "../../state/shell.ts";
import { useMoment, useShown } from "../bench/data.ts";
import { useLocal } from "../bench/local.ts";
import { useTimeline } from "../state.ts";
import { PERCENT } from "./places.ts";

const MINUTE = 60_000;
/** So long after the plan changed the end says by how much it moved. */
const TELLS_LATER = 8 * MINUTE;

const minuteOf = (at: number): number => Math.floor(at / MINUTE);

/** By how many minutes the end moved back when the plan changed, while that is news. */
export function laterBy({ at, changed }: Pick<Scene, "at" | "changed">): number {
  if (!changed || at - changed.at >= TELLS_LATER) return 0;
  const { before, after } = changed.end;
  return before === null || after === null ? 0 : Math.max(0, minuteOf(after) - minuteOf(before));
}

const percentOf = (scene: Scene | null) =>
  scene?.plan && scene.percent
    ? { ...scene.percent, isProposed: scene.plan.state === "proposed" }
    : null;

/** `isTiny`: two cards leave it no room for more than the number. */
export function Percentage({
  ref,
  isTiny,
  left,
}: {
  ref: Ref<HTMLDivElement>;
  isTiny: boolean;
  left: number;
}) {
  useLanguage();
  const at = useMoment();
  const shown = useShown(percentOf);
  const now = useScene("events", (scene) => scene?.percent?.value ?? null);
  // A change the person said they saw is news no more.
  const seen = useLocal((local) => local.seen);
  if (!shown) return null;
  const { value, estimate, steps: count, done, was, undone, isProposed } = shown;

  const line = () => {
    if (at !== null) return now === null ? null : t("time.past.now", { percent: now });
    if (isProposed) return t("canvas.percent.steps", { count });
    if (was && was.at > (seen ?? 0) && value !== null && was.value > value)
      return undone > 0
        ? t("canvas.percent.undone", { value: was.value, count: undone })
        : t("canvas.percent.fell", { value: was.value });
    return t("canvas.percent.done", { count, done });
  };
  const said = line();
  const parts = [value !== null && `${value}%`, estimate && t("kit.source.estimate"), said];
  return (
    <div
      ref={ref}
      className={names("tl-wide-percent", isTiny && "tl-wide-percent-tiny")}
      style={{ maxWidth: left - PERCENT.x }}
      data-percent={value ?? undefined}
    >
      <p className="ui-unseen">{parts.filter(Boolean).join(", ")}</p>
      <div aria-hidden="true">
        {value !== null && (
          <b>
            {value}
            <i>%</i>
          </b>
        )}
        {!isTiny && (
          <p data-tip-cut="">
            {estimate && <Source kind="estimate" />} {said}
          </p>
        )}
      </div>
    </div>
  );
}

const endOf = (scene: Scene | null) => {
  if (!scene?.plan || !scene.end) return null;
  const { at, none, estimate } = scene.end;
  const stopped = none?.why === "stopped" ? scene.steps.find(({ id }) => id === none.step) : null;
  return { at, estimate, later: laterBy(scene), stopped: stopped?.since ?? null };
};

/** When the plan ends, or why nobody can say. */
export function End({
  ref,
  place: { x, y },
  isTiny,
  left,
}: {
  ref: Ref<HTMLDivElement>;
  place: { x: number; y: number };
  isTiny: boolean;
  left: number;
}) {
  useLanguage();
  const id = useId();
  const isAway = !useHostReady();
  const shown = useShown(endOf);
  if (!shown) return null;
  const { at, estimate, later, stopped } = shown;
  const word = t(estimate ? "time.end" : "time.wide.finished");
  // As the drift of the end says it.
  const unknown = [
    t("time.drift.unknown"),
    ...(stopped === null ? [] : [t("time.step.stoppedAt", { time: clockTime(stopped) })]),
  ];
  const said =
    at === null
      ? unknown.join(", ")
      : [`${word} ${clockTime(at)}`, estimate && t("kit.source.estimate")]
          .filter(Boolean)
          .join(", ");
  return (
    <div
      ref={ref}
      className={names("tl-wide-end", isTiny && "tl-wide-end-tiny")}
      style={{ left: x, top: y, maxWidth: left - x }}
    >
      <span id={id} className="ui-unseen">
        {said}
      </span>
      {at === null ? (
        unknown.map((part) => (
          <span key={part} aria-hidden="true">
            {part}
          </span>
        ))
      ) : (
        <span aria-hidden="true" className="tl-wide-end-at">
          {word} <b>{clockTime(at)}</b> {estimate && <Source kind="estimate" />}
        </span>
      )}
      {isAway ? (
        <span>{t("canvas.percent.asOf", { time: clockTime(currentMoment()) })}</span>
      ) : (
        <button
          type="button"
          className="tl-wide-link"
          aria-describedby={id}
          onClick={() => useTimeline.getState().set({ page: "drift" })}
        >
          {later > 0 ? t("time.wide.later", { count: later }) : t("time.wide.why")}
        </button>
      )}
    </div>
  );
}
