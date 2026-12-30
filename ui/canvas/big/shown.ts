// What the block of a feature says, read from the scene (docs/canvas-timeline.md section 12). The
// scene goes on each second; what is read of it here goes on by the minute.
import type { Tool } from "../../../shared/journal.ts";
import { clockTime, minutesCount } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { MINUTE, type Wait } from "../../scene/forecast.ts";
import type { Scene, SceneFeature, SceneStep, StepLook } from "../../scene/types.ts";
import type { Canvas } from "../state.ts";
import type { Drawn } from "./lines.ts";

export interface Shown {
  id: string;
  name: string;
  after: readonly string[];
  look: StepLook;
  /** `Feature.percent`. */
  percent: number | null;
  /** One of its steps is being done: then light runs around it and dots run into it. */
  isWorked: boolean;
  /** Those of the steps that give it its look. Empty where nobody is known. */
  agents: readonly Tool[];
  /** The whole minutes it was worked on, or its oldest request waits. Null where nobody can say. */
  minutes: number | null;
  /** Since when it stands still. */
  since: number | null;
  /** The number of its oldest request. */
  number: number | null;
}

/**
 * How a feature is drawn: as the step that needs the person most, then as the one that goes on. One
 * that has begun and is not done is being done, also in the moment between two of its steps.
 */
export function lookOf(looks: SceneFeature["looks"]): StepLook {
  if (looks.waiting > 0) return "waiting";
  if (looks.stopped > 0) return "stopped";
  if (looks.doing > 0) return "doing";
  if (looks.done > 0) return looks.todo > 0 ? "doing" : "done";
  // Dropped steps count for nothing. A feature that has no others is dropped as they are.
  return looks.todo === 0 && looks.dropped > 0 ? "dropped" : "todo";
}

/** How long at least one of these steps was worked on. The times in which the person was asked are not. */
function workedOn(
  steps: readonly SceneStep[],
  waits: ReadonlyMap<string, readonly Wait[]>,
  at: number,
): number | null {
  const times = steps.flatMap(({ id, look, started, ended }) => {
    const until = look === "done" ? ended : look === "todo" || look === "dropped" ? null : at;
    if (started === null || until === null) return [];
    const parts: [from: number, to: number][] = [];
    let from = started;
    for (const wait of waits.get(id) ?? []) {
      if (wait.from > from) parts.push([from, Math.min(wait.from, until)]);
      from = Math.max(from, wait.to);
    }
    return [...parts, [from, until] as [number, number]].filter(([start, end]) => end > start);
  });
  if (times.length === 0) return null;
  let [all, reached] = [0, -Infinity];
  for (const [from, to] of times.sort(([a], [b]) => a - b)) {
    all += Math.max(0, to - Math.max(from, reached));
    reached = Math.max(reached, to);
  }
  return Math.floor(all / MINUTE);
}

export function featuresOf(
  scene: Scene | null,
  waits: ReadonlyMap<string, readonly Wait[]>,
): Shown[] {
  if (!scene?.plan) return [];
  const byId = new Map(scene.steps.map((step) => [step.id, step]));
  return scene.features.map(({ id, name, after, percent, looks, steps }): Shown => {
    const look = lookOf(looks);
    const all = steps.flatMap((step) => byId.get(step) ?? []);
    const own = all.filter((step) => step.look === look);
    const number = Math.min(...own.map((step) => step.number ?? Infinity));
    const request = scene.requests.find((one) => one.number === number);
    const left = own.flatMap(({ since }) => since ?? []);
    return {
      ...{ id, name, after, percent, look },
      isWorked: look === "doing" && own.length > 0,
      agents:
        look === "todo" || look === "dropped"
          ? []
          : [...new Set(own.flatMap((step) => step.agents))],
      minutes:
        look === "doing"
          ? workedOn(all, waits, scene.at)
          : look === "waiting"
            ? (request?.minutes ?? null)
            : null,
      since: look === "stopped" && left.length > 0 ? Math.max(...left) : null,
      number: look === "waiting" && request ? number : null,
    };
  });
}

/** Being done, waiting or standing still: a block of these is higher, and has its name at 35 %. */
export const isLive = ({ look }: Pick<Shown, "look">): boolean =>
  look === "doing" || look === "waiting" || look === "stopped";

/** Whether the filter keeps it. A block that is left out is pale and stays where it is. */
export const isKept = (feature: Shown, filter: Canvas["filter"]): boolean =>
  filter === "all" || (filter === "moving" ? isLive(feature) : feature.look === "waiting");

/** The second line. */
export function lineOf({ look, percent, minutes, since }: Shown): string | null {
  switch (look) {
    case "doing": {
      const time =
        minutes === null ? [] : [minutes < 1 ? t("canvas.step.justNow") : minutesCount(minutes)];
      return [...(percent === null ? [] : [`${percent}%`]), ...time].join(", ") || null;
    }
    case "waiting":
      if (minutes === null) return null;
      return minutes < 1 ? t("canvas.step.waitsNow") : t("canvas.step.waits", { count: minutes });
    case "stopped":
      return since === null ? null : t("canvas.step.stopped", { time: clockTime(since) });
    default:
      return null;
  }
}

/** The line into a feature: whole from its beginning on, yellow while it waits. */
export function drawnOf({ look, isWorked, agents }: Shown): Drawn {
  if (look === "waiting") return { look: "held", agent: null };
  if (isWorked) return { look: "doing", agent: agents[0] ?? null };
  return { look: look === "dropped" ? "off" : look === "todo" ? "todo" : "done", agent: null };
}

/** How many features count, and how many of them are done. */
export function countOf(features: Scene["features"]): { count: number; done: number } {
  const looks = features.map((feature) => lookOf(feature.looks));
  return {
    count: looks.filter((look) => look !== "dropped").length,
    done: looks.filter((look) => look === "done").length,
  };
}
