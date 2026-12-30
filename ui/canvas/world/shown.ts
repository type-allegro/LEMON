// What the plan at 100 % shows, read from the scene (docs/canvas-timeline.md section 12). The scene
// goes on each second; what is read of it here goes on by the minute.
import type { AppRequest } from "../../../shared/app.ts";
import type { Coded, Tool } from "../../../shared/journal.ts";
import { asDays } from "../../kit/days.ts";
import { clockTime, minutesCount, minutesPassed } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { asksFor } from "../../lite/asks.ts";
import { MINUTE, waitedFor, type Wait } from "../../scene/forecast.ts";
import type { Scene, SceneRequest, SceneStep } from "../../scene/types.ts";
import type { Last } from "./deeds.ts";

/** For so long the block of the plan says that it changed. */
const CHANGED_MS = 20 * MINUTE;

export interface Shown extends Pick<Scene, "features" | "steps" | "calls" | "requests"> {
  plan: NonNullable<Scene["plan"]>;
  /** When the plan changed, while that is new. */
  changed: number | null;
  /** How many steps count. */
  count: number;
  /** How many whole minutes each step was worked on or waits, by its ID. */
  minutes: Readonly<Record<string, number>>;
}

export function shownOf(
  scene: Scene | null,
  waits: ReadonlyMap<string, readonly Wait[]>,
): Shown | null {
  if (!scene?.plan) return null;
  const { at, plan, features, steps, calls, requests, changed, percent } = scene;
  const minutes: Record<string, number> = {};
  for (const { id, look, started, request, place } of steps) {
    if (look === "doing" && started !== null) {
      // What was read of a paired computer goes no further than that.
      const end = Math.max(started, Math.min(at, place?.away ?? at));
      const worked = end - started - waitedFor(waits.get(id) ?? [], started, end);
      minutes[id] = Math.max(0, Math.floor(worked / MINUTE));
    }
    const asked = look === "waiting" && requests.find((one) => one.id === request);
    if (asked) minutes[id] = asked.minutes;
  }
  return {
    ...{ plan, features, steps, calls, requests, minutes },
    changed: changed && at - changed.at < CHANGED_MS ? changed.at : null,
    count: percent?.steps ?? 0,
  };
}

/** The step of the request the pointer is on, and those that wait for it. */
export function heldBy(requests: Shown["requests"], hot: string | null): ReadonlySet<string> {
  const request = requests.find(({ id }) => id === hot);
  return new Set(request ? [...(request.step ? [request.step] : []), ...request.blocks] : []);
}

/** The codes of what the host found that a command does. */
const codesOf = (said: Coded | null): string[] =>
  said === null
    ? []
    : [
        said.code,
        ...Object.values(said.args).flatMap((one) => (typeof one === "object" ? codesOf(one) : [])),
      ];

/** What is asked at a step, in the few words of its block. `branch` is that of the project. */
export function askedFor(request: AppRequest, branch: string | null): string {
  const { title, detail } = request;
  if (request.where !== "terminal" && detail.kind === "tool") {
    if (title.code.startsWith("ask.title.install")) return t("canvas.step.install");
    if (codesOf(detail.changes).some((code) => code.startsWith("approval.does.delete")))
      return t("canvas.step.delete");
  }
  return asksFor(request, branch);
}

/** Two answers to one question, as the block of its step shows them. */
export interface Conflict {
  /** The example they differ in, which the title of the request names. */
  input: string | null;
  answers: readonly { side: string; agents: readonly Tool[]; answer: string | null }[];
}

export function conflictOf(asked: SceneRequest | undefined): Conflict | null {
  const request = asked?.request;
  if (request?.detail.kind !== "conflict") return null;
  const { sides } = request.detail;
  const { input } = request.title.args;
  const given = sides.map(({ answer }) => answer);
  const said = asDays(given);
  return {
    input: typeof input === "string" ? input : null,
    answers: sides.map(({ agent, tools }, i) => ({
      ...{ side: agent, agents: tools, answer: said[i] ?? null },
    })),
  };
}

/**
 * What the second line of a block can say, the longest first: what does not fit gives way to the
 * next one. Empty where there is nothing to say.
 */
export function linesOf(
  step: SceneStep,
  minutes: number | undefined,
  last: Last | undefined,
  request: AppRequest | null,
  branch: string | null,
): string[] {
  const { look, now, since, ended, undone, limit } = step;
  switch (look) {
    case "todo": {
      if (undone === null) return [];
      const time = clockTime(undone);
      return [
        ...[t("kit.undone.at", { time }), t("kit.state.undone")],
        ...[t("kit.undone.time", { time }), t("kit.undone.word")],
      ];
    }
    case "doing": {
      if (limit !== null) return [t("kit.state.limit"), t("limit.word")];
      const least =
        minutes === undefined
          ? []
          : [minutes < 1 ? t("canvas.step.justNow") : minutesPassed(minutes)];
      if (!now) return least;
      return minutes ? [`${now}, ${minutesCount(minutes)}`, now, ...least] : [now, ...least];
    }
    case "waiting":
      return request && request.detail.kind !== "conflict" ? [askedFor(request, branch)] : [];
    case "stopped":
      return since === null ? [] : [t("canvas.step.stopped", { time: clockTime(since) })];
    case "done": {
      if (ended === null) return [];
      const tests = last?.check?.ok ? last.check.tests : null;
      const time = clockTime(ended);
      return tests
        ? [`${time}, ${t("canvas.step.passed", { count: tests.passed })}`, time]
        : [time];
    }
    default:
      return [];
  }
}

/** The first that has room, else the last one. */
export const fitting = (
  lines: readonly string[],
  room: number,
  width: (text: string) => number,
): string | null => lines.find((line) => width(line) <= room) ?? lines.at(-1) ?? null;
