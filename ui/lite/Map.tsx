// The map of the project on screen: the steps of its plan, its features from afar, or the way so far
// of a conversation without a plan (docs/desktop.md 8.7 and chapter 11).
import { memo, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import type { Plan } from "../../shared/plan.ts";
import { Icon } from "../base/Icon.tsx";
import { names } from "../base/names.ts";
import { useNow } from "../base/now.ts";
import { Cut } from "../base/Tooltip.tsx";
import { formatNumber, t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { useView } from "../state/view.ts";
import { FeatureBlock, InstructionBlock, StepBlock } from "./Block.tsx";
import { usePart, type MapActs } from "./context.ts";
import { Frame, placeOf, type Parts } from "./Frame.tsx";
import { Header } from "./Header.tsx";
import { Looking, type Scene } from "./looking.ts";
import type { Depth } from "./map/far.ts";
import { free } from "./map/free.ts";
import { free as roomOf, inOrder, type Layout, type View } from "./map/shape.ts";
import { Maps } from "./maps.ts";
import { agentsOf, doneBy, isStopped, marks, versionOf, workOf } from "./model.ts";
import { Reading } from "./Reading.tsx";
import { PART, Stage } from "./stage.ts";
import type { Work } from "./work.ts";
import "./Map.css";

const Heading = memo(function Heading({
  feature,
  name,
  percent,
}: {
  feature: string;
  name: string;
  percent: number;
}) {
  useLanguage();
  return (
    <h2 ref={usePart(PART.heading(feature))} className="lite-heading">
      <Cut>{name}</Cut>
      {percent === 100 ? (
        <>
          <span className="ui-unseen">{t("lite.state.done")}</span>
          <Icon name="check" size={13} weight={2.2} />
        </>
      ) : (
        percent > 0 && <em>{formatNumber(percent / 100, { style: "percent" })}</em>
      )}
    </h2>
  );
});

/** Why a step came or went, in the words of the agent. */
const Reason = memo(function Reason({
  step,
  text,
  came,
}: {
  step: string;
  text: string;
  came: boolean;
}) {
  useLanguage();
  const word = t("lite.added");
  // Many an agent begins its reason with the word. That a step was dropped the step itself says.
  const isSaid = !came || text.toLowerCase().startsWith(word.toLowerCase());
  return (
    <p
      ref={usePart(PART.reason(step))}
      className={names("lite-reason", !came && "lite-reason-went")}
    >
      {came && <Icon name="plus" size={12} weight={2.2} />}
      {!isSaid && <span className="ui-unseen">{word}: </span>}
      <Cut>{text}</Cut>
    </p>
  );
});

const Goal = memo(function Goal({ done, version }: { done: boolean; version: string | null }) {
  useLanguage();
  return (
    <div
      ref={usePart(PART.goal)}
      className={names("lite-block lite-goal", done ? "lite-done" : "lite-todo")}
    >
      <b>
        <Cut>{version === null ? t("lite.goal") : t("lite.goal.version", { version })}</Cut>
      </b>
    </div>
  );
});

/** Every part of a plan's map by its name. Those that did not change are the same to React. */
function partsOf(plan: Plan, map: Layout, { waits, ended }: Pick<Work, "waits" | "ended">): Parts {
  const parts = new Map<string, ReactElement>();
  const features = new Map(plan.features.map((feature) => [feature.id, feature]));
  const steps = new Map(plan.steps.map((step) => [step.id, step]));
  if (map.goal) parts.set(PART.goal, <Goal done={map.goal.done} version={versionOf(plan.title)} />);
  if (map.kind === "far") {
    for (const { id, look, later, owners } of map.blocks) {
      const doing = plan.steps.filter((step) => step.feature === id && step.state === "doing");
      const stopped =
        look === "doing" && doing.length > 0 && doing.every((step) => isStopped(step, ended));
      parts.set(
        PART.block(id),
        <FeatureBlock
          feature={features.get(id)!}
          {...{ look, later, stopped }}
          agents={agentsOf(owners).join(" ")}
        />,
      );
    }
    return parts;
  }
  const by = doneBy(plan);
  for (const { feature: id, percent } of map.headings)
    parts.set(
      PART.heading(id),
      <Heading feature={id} name={features.get(id)!.name} percent={percent} />,
    );
  for (const { step, text, place } of map.reasons)
    parts.set(PART.reason(step), <Reason {...{ step, text }} came={place === "above"} />);
  for (const { id, look, later, opened } of map.blocks) {
    const step = steps.get(id)!;
    const stopped = look === "doing" && isStopped(step, ended);
    parts.set(
      PART.block(id),
      <StepBlock
        {...{ step, look, later, opened, stopped }}
        by={by.get(id) ?? null}
        request={look === "waiting" ? (waits.get(id) ?? null) : null}
      />,
    );
  }
  return parts;
}

/** The plan as a list, for the keyboard and a screen reader. The places are the stage's. */
function PlanList({ plan, kind, parts }: { plan: Plan; kind: Layout["kind"]; parts: Parts }) {
  const features = inOrder(plan.features);
  return (
    <>
      <ul aria-label={plan.title}>
        {kind === "far"
          ? features.map(({ id }) => {
              const block = parts.get(PART.block(id));
              return block && <li key={id}>{block}</li>;
            })
          : features.map(({ id }) => {
              const steps = inOrder(
                plan.steps.filter((step) => step.feature === id && parts.has(PART.block(step.id))),
              );
              if (steps.length === 0) return null;
              return (
                <li key={id}>
                  {parts.get(PART.heading(id))}
                  <ul>
                    {steps.map((step) => {
                      const block = parts.get(PART.block(step.id));
                      return (
                        block && (
                          <li key={step.id}>
                            {block}
                            {parts.get(PART.reason(step.id))}
                          </li>
                        )
                      );
                    })}
                  </ul>
                </li>
              );
            })}
      </ul>
      {parts.get(PART.goal)}
    </>
  );
}

const NOWHERE: ReadonlyMap<string, string> = new Map();

export interface MapViewProps {
  work: Work;
  size: { width: number; height: number };
  /** The panel of the requests is open and takes its width. */
  panel: boolean;
}

export function MapView({ work, size, panel }: MapViewProps) {
  const { plan, waits, asking, ended, turns } = work;
  const of = `${work.project ?? ""} ${plan?.id ?? ""}`;
  const [stage] = useState(() => new Stage());
  const [maps] = useState(() => new Maps());
  /** Where the map was left before the other mode was on screen. */
  const [left] = useState(() => {
    const { places } = useView.getState();
    const kind = (["near", "far"] as const).find((one) => places[placeOf(of, one)]?.zoom);
    const place = kind && places[placeOf(of, kind)];
    return kind && place ? { kind, camera: { ...place, scale: place.zoom! } } : null;
  });
  const [looking] = useState(() => {
    const own = new Looking(stage);
    if (left) own.begin(left.camera);
    return own;
  });
  /** What the person chose, for this plan only. */
  const [chosen, choose] = useState<{ of: string; depth: Depth | null }>({
    of,
    depth: plan && left ? left.kind : null,
  });
  const [open, setOpen] = useState<{ of: string; step: string; height: number | null } | null>(
    null,
  );
  const goal = useRef<string | null>(null);

  const marked = useNow((now) => (plan ? JSON.stringify(marks(plan, now)) : ""));
  const opened =
    open?.of === of && plan?.steps.some(({ id, state }) => id === open.step && state !== "dropped")
      ? open
      : null;
  const view = useMemo((): View => {
    const { came, went } =
      marked === "" ? { came: [], went: [] } : (JSON.parse(marked) as ReturnType<typeof marks>);
    return { ...size, panel, waiting: [...waits.keys()], asking, opened, came, went };
  }, [size, panel, waits, asking, opened, marked]);

  const sight = plan ? maps.see(plan, view) : null;
  const depth = (chosen.of === of ? chosen.depth : null) ?? sight?.standing ?? "near";
  const way = useMemo(() => (plan ? null : free(turns, view)), [plan, turns, view]);
  const map = way ?? sight![depth];

  const scene = useMemo((): Scene => {
    const home = plan ? new Map(plan.steps.map((step) => [step.id, step.feature])) : NOWHERE;
    const at = plan ? workOf(plan.steps, asking, ended) : null;
    const step = opened?.step ?? at?.id ?? null;
    const doing = map.kind === "far" && step !== null ? (home.get(step) ?? null) : step;
    return {
      ...{ of, map, sight, home },
      header: (sight ? sight[sight.standing] : map).scale,
      room: { width: roomOf(view), height: view.height },
      // Without a plan the last instruction is the work.
      work: plan ? doing : (map.blocks.at(-1)?.id ?? null),
    };
  }, [of, plan, map, sight, view, asking, ended, opened]);

  const parts = useMemo((): Parts => {
    if (plan) return partsOf(plan, map, { waits, ended });
    return new Map(
      turns.map((turn) => [PART.block(turn.id), <InstructionBlock key={turn.id} of={turn} />]),
    );
  }, [plan, map, waits, ended, turns]);

  const now = useRef({ of, plan, kind: map.kind });
  useEffect(() => {
    now.current = { of, plan, kind: map.kind };
    looking.onDepth = (next) => choose({ of, depth: next });
  });
  const acts = useMemo(
    (): MapActs => ({
      stage,
      press(id) {
        const { of, plan, kind } = now.current;
        if (kind === "far") {
          const steps = inOrder(plan?.steps ?? []);
          goal.current =
            steps.find((step) => step.feature === id && step.state !== "dropped")?.id ?? null;
          return looking.into(id);
        }
        setOpen((open) =>
          open?.of === of && open.step === id ? null : { of, step: id, height: null },
        );
      },
      measured: (step, height) =>
        setOpen((open) =>
          open?.step === step && open.height !== height ? { ...open, height } : open,
        ),
    }),
    [stage, looking],
  );

  return (
    <Frame
      {...{ stage, looking, acts, scene, size, parts, goal }}
      opened={map.kind === "near" ? (opened?.step ?? null) : null}
      onClose={() => setOpen(null)}
      header={(over) =>
        work.title === null ? (
          <></>
        ) : (
          <Header
            title={work.title}
            plan={plan ?? null}
            replaced={work.replaced}
            goesOn={work.goesOn}
            over={over}
          />
        )
      }
      foot={<Reading part={work.reading} unread={work.unread} />}
    >
      {plan ? (
        <PlanList {...{ plan, parts }} kind={map.kind} />
      ) : (
        <ol>
          {turns.map(({ id }) => (
            <li key={id}>{parts.get(PART.block(id))}</li>
          ))}
        </ol>
      )}
    </Frame>
  );
}
