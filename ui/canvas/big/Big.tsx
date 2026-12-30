// A plan of five features or more (docs/canvas-timeline.md section 12, and SPEC.md 7.5 of the
// reference): a feature as one block, with its second line at 70 % and as a bar at 35 %. Its element is
// as large as the plan it draws; the board moves it. A block is no button: what waits for the person
// is answered in the panel.
import { memo, useCallback, useMemo } from "react";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { AgentMarks } from "../../kit/AgentMark.tsx";
import { StateMark } from "../../kit/StateMark.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import type { Scene } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { useProject } from "../../state/data.ts";
import { useHostReady } from "../../state/shell.ts";
import { useCanvas } from "../state.ts";
import { useWaits } from "../world/deeds.ts";
import type { Box } from "../world/layout.ts";
import { Wires } from "../world/Wires.tsx";
import { boxesOf, type BigLevel } from "./boxes.ts";
import { useHasEnded } from "./ended.ts";
import { linesOf } from "./lines.ts";
import { placesOf } from "./places.ts";
import { drawnOf, featuresOf, isKept, isLive, lineOf, type Shown } from "./shown.ts";
// The lines are those of the plan at 100 %, and so are the ways in which things move.
import "../world/world.css";
import "./big.css";

/** What the blocks say, for the plan and for its small map. */
export function useFeatures(): readonly Shown[] {
  const waits = useWaits(useProject()?.id ?? null);
  return useScene(
    "waits",
    useCallback((scene: Scene | null) => featuresOf(scene, waits), [waits]),
  );
}

/** How the light runs around a block. Not all of them at the same place. */
const BEAM_MS = 5500;
function Beam({ id, w, h }: { id: string } & Pick<Box, "w" | "h">) {
  const from = [...id].reduce((sum, letter) => sum * 31 + letter.charCodeAt(0), 0) % BEAM_MS;
  return (
    <svg className="cv-b-beam" width={w} height={h} aria-hidden="true">
      <rect
        {...{ x: 1, y: 1, width: w - 2, height: h - 2, rx: 11, pathLength: 100 }}
        style={{ animationDelay: `-${from}ms` }}
      />
    </svg>
  );
}

interface BlockProps {
  feature: Shown;
  level: BigLevel;
  box: Box;
  /** The filter leaves it out. */
  isPale: boolean;
  /** The host is away: nothing moves. */
  isAway: boolean;
}

const Block = memo(function Block({ feature, level, box, isPale, isAway }: BlockProps) {
  useLanguage();
  const { id, name, look, percent, isWorked, agents, number } = feature;
  const [agent] = agents;
  const isBar = level === 35;
  const request = number === null ? null : t("canvas.step.request", { number });
  const frame = {
    className: names(
      "cv-b-block",
      `cv-b-${look}`,
      isBar && "cv-b-bar",
      isWorked && agent && `kit-of-${agent}`,
      isPale && "cv-b-pale",
    ),
    style: { left: box.x, top: box.y, width: box.w, height: box.h },
    "data-feature": id,
  };
  if (isBar)
    return (
      <div
        {...frame}
        {...tip(name)}
        role="img"
        aria-label={[name, t(`kit.state.${look}`), ...(request ? [request] : [])].join(", ")}
      >
        {isLive(feature) && <b>{name}</b>}
      </div>
    );
  const line = lineOf(feature);
  return (
    <div {...frame}>
      {isWorked && !isAway && <Beam id={id} w={box.w} h={box.h} />}
      <div className="cv-b-title">
        <StateMark
          state={look}
          color={isWorked && agent ? "var(--a)" : undefined}
          part={look === "doing" && percent !== null ? percent / 100 : undefined}
        />
        <b data-tip-cut="">{name}</b>
      </div>
      {line !== null && (
        <div className="cv-b-line">
          {agents.length > 0 && <AgentMarks agents={agents} size={14} />}
          <span data-tip-cut="">{line}</span>
        </div>
      )}
      {request !== null && (
        <em className="cv-b-pin" role="img" aria-label={request}>
          {number}
        </em>
      )}
    </div>
  );
});

export function Big({ level }: { level: BigLevel }) {
  const project = useProject()?.id ?? null;
  const features = useFeatures();
  const isAway = !useHostReady();
  const chosen = useCanvas((canvas) => canvas.filter);
  // Where the filter is not offered it leaves nothing out.
  const filter = useHasEnded() ? "all" : chosen;

  const { blocks, width, height, wires } = useMemo(() => {
    const byId = new Map(features.map((feature) => [feature.id, feature]));
    const places = placesOf(features);
    const boxes = boxesOf(places, level, (id) => isLive(byId.get(id)!));
    const wires = linesOf(features, places, boxes.blocks, level, (id) => drawnOf(byId.get(id)!));
    return { ...boxes, wires };
  }, [features, level]);

  if (features.length === 0) return null;
  return (
    <div key={project} className="cv-b-world" style={{ width, height }}>
      <Wires wires={wires} width={width} height={height} />
      {features.map((feature) => (
        <Block
          key={feature.id}
          {...{ feature, level, isAway }}
          box={blocks.get(feature.id)!}
          isPale={!isKept(feature, filter)}
        />
      ))}
    </div>
  );
}
