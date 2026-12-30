// What the day of all projects shows (docs/canvas-timeline.md section 13, SPEC.md 8.13): a project for
// each in which a conversation worked today, a row for each of these conversations, and its clips.
// They come out of the plan and the calls the host tells and of nothing else, by one rule for every
// project. Pure: no React, no DOM.
import type { AppRequest, Call, Project } from "../../../shared/app.ts";
import type { Plan, PlanStep } from "../../../shared/plan.ts";
import { NEIGHBOUR_MS } from "../../pro/timeline/calc/events.ts";

/** The scale begins at this hour, or earlier when somebody worked before it. */
const MORNING = 9;
/** What is left free right of now, for what waits there. */
const AHEAD_MS = 60 * 60_000;

export interface DayClip {
  /** The feature that was worked on, or the title of a conversation that has no step. */
  name: string;
  from: number;
  to: number;
}

export interface DayRow {
  call: Call;
  /** The earliest first. No two of them share a moment. */
  clips: DayClip[];
  /** Since when the conversation waits for the person, null while it does not. */
  waits: number | null;
}

export interface DayProject {
  project: Project;
  plan: Plan | null;
  rows: DayRow[];
  /** What waits for the person, the oldest first. */
  requests: AppRequest[];
}

export interface Day {
  /** The two ends of the scale. */
  from: number;
  to: number;
  now: number;
  projects: DayProject[];
}

export interface Known {
  projects: readonly Project[];
  calls: readonly Call[];
  /** The requests that are open, the oldest first. */
  requests: readonly AppRequest[];
  /** By the ID of the project; none for a project without a plan. */
  plans: Readonly<Record<string, Plan | null | undefined>>;
  now: number;
}

/** Work on one thing. `key` is the feature; the time a conversation has no step for has none. */
interface Piece extends DayClip {
  key: string | null;
}

export const midnightOf = (now: number): number => new Date(now).setHours(0, 0, 0, 0);
const hourOf = (at: number): number => new Date(at).setMinutes(0, 0, 0);

const isAtWork = ({ state }: Call): boolean => state === "working" || state === "waiting";

/** Whether something of a conversation can be of today, so that its plan is worth asking for. */
export const isOfToday = (call: Call, now: number): boolean =>
  call.ended === null || call.ended.at >= midnightOf(now);

/** When the work on a step was over, null while it goes on. */
const endOf = ({ state, ended, reason }: PlanStep): number | null =>
  ended ?? (state === "dropped" ? (reason?.at ?? null) : null);

/**
 * What one conversation did today, each step by itself. `asked` says since when a step waits for the
 * person: nobody works on it from then on, whoever of its conversations asked.
 */
function piecesOf(
  call: Call,
  plan: Plan | null,
  asked: ReadonlyMap<string | null, number>,
  now: number,
): Piece[] {
  const midnight = midnightOf(now);
  // The work of a conversation that ended stands still where it ended.
  const last = call.ended?.at ?? now;
  const own = (plan?.steps ?? []).filter((step) => {
    if (step.started === null || !step.owners.includes(call.id)) return false;
    const end = endOf(step);
    // A step that was left open on another day says nothing of today, unless it is worked on now.
    return Math.max(step.started, end ?? 0) >= midnight || (end === null && isAtWork(call));
  });
  if (own.length > 0) {
    const features = new Map(plan?.features.map(({ id, name }) => [id, name]));
    return own.flatMap((step): Piece[] => {
      const from = step.started ?? 0;
      const held = asked.get(step.id) ?? Infinity;
      if (held <= from) return [];
      const to = Math.max(from, Math.min(endOf(step) ?? last, last, held));
      const name = features.get(step.feature) ?? step.name;
      return [{ key: step.feature, name, from, to }];
    });
  }
  if (call.called < midnight && !isAtWork(call)) return [];
  return [{ key: null, name: call.title, from: call.called, to: Math.max(call.called, last) }];
}

/**
 * The pieces of one conversation in one line. Where two are open at the same time the one that began
 * later is what was worked on, and of two that began together the one that was over first. What
 * follows on the same feature without a pause is one clip; what a pause is, is the same as for the
 * clips of the time board (ui/scene/clips.ts).
 */
function lineOf(pieces: readonly Piece[]): Piece[] {
  let line: Piece[] = [];
  // Each lies over the ones before it, so of two that are alike the first of the plan comes last.
  const order = pieces.toReversed().sort((a, b) => a.from - b.from || b.to - a.to);
  for (const piece of order) {
    line = line.flatMap((one) =>
      one.to <= piece.from
        ? [one]
        : [
            { ...one, to: piece.from },
            { ...one, from: piece.to },
          ].filter(({ from, to }) => from < to),
    );
    line.push(piece);
  }
  const joined: Piece[] = [];
  for (const piece of line.sort((a, b) => a.from - b.from)) {
    const before = joined.at(-1);
    if (before && before.key === piece.key && piece.from - before.to <= NEIGHBOUR_MS)
      before.to = Math.max(before.to, piece.to);
    else joined.push({ ...piece });
  }
  return joined;
}

/** The conversation a request stands with: its own, else the one that worked on its step first. */
const waiterOf = ({ call, step }: AppRequest, plan: Plan | null): string | null =>
  call ?? plan?.steps.find(({ id }) => id === step)?.owners[0] ?? null;

/** Who works comes first, then who called first; of those that called together the plan decides. */
function inOrder(rows: DayRow[], plan: Plan | null): DayRow[] {
  const steps = plan?.steps ?? [];
  const isOpen = ({ call }: DayRow) =>
    isAtWork(call) || steps.some((step) => step.state === "doing" && step.owners.includes(call.id));
  const place = ({ call }: DayRow) => {
    const orders = steps.flatMap(({ owners, order }) => (owners.includes(call.id) ? [order] : []));
    return Math.min(...orders, Number.MAX_SAFE_INTEGER);
  };
  return rows.sort(
    (a, b) =>
      Number(isOpen(b)) - Number(isOpen(a)) || a.call.called - b.call.called || place(a) - place(b),
  );
}

export function dayOf({ projects, calls, requests, plans, now }: Known): Day {
  const midnight = midnightOf(now);
  /** When the first thing of today began; what began before today was seen until it ended. */
  let first = now;
  const shown = projects.flatMap((project): DayProject[] => {
    const plan = plans[project.id] ?? null;
    // An agent that asked and works on does not wait (section 3).
    const waiting = requests.filter((one) => one.project === project.id && !one.goesOn);
    // The oldest is the last that is written.
    const asked = new Map(waiting.toReversed().map(({ step, at }) => [step, at]));
    const rows = calls.flatMap((call): DayRow[] => {
      if (call.project !== project.id) return [];
      const line = lineOf(piecesOf(call, plan, asked, now)).filter(({ to }) => to >= midnight);
      const own = waiting.find((one) => waiterOf(one, plan) === call.id);
      const waits = own ? Math.min(own.at, now) : null;
      if (line.length === 0 && waits === null) return [];
      for (const { from, to } of line) first = Math.min(first, from >= midnight ? from : to);
      if (waits !== null && waits >= midnight) first = Math.min(first, waits);
      const clips = line.flatMap(({ name, from, to }): DayClip[] => {
        const end = waits === null ? to : Math.min(to, waits);
        return end > from || waits === null ? [{ name, from, to: end }] : [];
      });
      return [{ call, clips, waits }];
    });
    if (rows.length === 0) return [];
    return [{ project, plan, rows: inOrder(rows, plan), requests: waiting }];
  });
  const from = Math.min(new Date(midnight).setHours(MORNING), hourOf(first));
  const inside = (at: number) => Math.max(at, from);
  return {
    ...{ from, to: now + AHEAD_MS, now },
    projects: shown.map((one) => ({
      ...one,
      rows: one.rows.map((row) => ({
        ...row,
        waits: row.waits === null ? null : inside(row.waits),
        clips: row.clips.map((clip) => ({
          ...clip,
          from: inside(clip.from),
          to: inside(clip.to),
        })),
      })),
    })),
  };
}
