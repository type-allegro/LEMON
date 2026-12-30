// A scene of the story in which conversations ended their turn at a usage limit, as the host tells it
// then (docs/inside.md section 10): each rests on the step it was at, with the sentence of its agent, and
// asks nothing any more. The reference has no such moment, so it is told on top of one of its scenes.
import type { AppEvent, AppState, Call, Limit } from "../../../shared/app.ts";
import type { Reminder } from "../../../shared/bridge.ts";
import { withReach } from "../../../ui/state/testing.ts";
import type { OpenOptions } from "../harness.ts";
import type { Sample } from "../sample.ts";
import { momentOf, time } from "./engine.ts";
import { eventsOf } from "./events.ts";

export const CLAUDE = "claude-code/t1";
export const CODEX = "codex/t2";
const MINUTE = 60_000;

/** What the agents say of it, each in the language it has. */
export const SENTENCES = {
  short: "You’ve reached your 5-hour limit.\nIt resets at 5 pm.",
  long: [
    "You have used all of the messages that your plan has for five hours, and all of the credits that were set aside for more of them.",
    "The limit resets at 5 pm. To go on before that, add credits at https://example.com/settings/usage/credits-of-this-workspace-and-of-everybody-in-it or choose a smaller model.",
    "What was done so far is kept. The tests of the month in local time are written and pass, and the change of the report is begun in src/report/month.mjs but not finished: two of its functions still build the month from UTC.",
    "Send a message after the reset and I go on with them.",
  ].join("\n\n"),
};

export interface AtLimit {
  /** The conversations that are at a limit. */
  calls?: readonly string[];
  /** So many minutes from now the limit ends, null when the agent did not say it. */
  until?: number | null;
  text?: string;
  /** What else is so with them. */
  more?: Partial<Call>;
}

export interface Reached {
  options: Required<Pick<OpenOptions, "scene" | "change">>;
  /** The end of the limit. */
  until: number;
  limit: Limit;
  /** The notification at the end, as the main process tells of it. */
  reminders: Reminder[];
  /** What these conversations had begun, over since their turn ended. For `happen` of the harness. */
  events: AppEvent[];
}

/** What to open the scene with after the limit, which was reached a minute before. */
export function reached(
  scene: string,
  { calls = [CLAUDE], until = 149, text = SENTENCES.short, more = {} }: AtLimit = {},
): Reached {
  const moment = momentOf(scene);
  const now = time(moment.heard);
  const end = until === null ? null : now + until * MINUTE;
  const limit: Limit = { at: now - MINUTE, text, until: end };
  return {
    ...{ limit, until: end ?? Number.NaN },
    reminders: end === null ? [] : calls.map((call) => ({ call, at: end })),
    events: eventsOf(moment)
      .filter(({ event }) => event.until === null && calls.includes(event.call ?? ""))
      .map(({ event }) => ({ ...event, until: limit.at })),
    options: {
      scene,
      change: (sample) => Object.assign(sample.state, at(sample, calls, limit, more)),
    },
  };
}

/** The state of the host with these conversations at the limit. */
function at(
  sample: Sample,
  ids: readonly string[],
  limit: Limit,
  more: Partial<Call>,
): Partial<AppState> {
  const { calls, requests, projects } = sample.state;
  for (const id of ids)
    if (!calls.some((call) => call.id === id)) throw new Error(`The scene has no ${id}`);
  const asks = requests.filter(({ call }) => call === null || !ids.includes(call));
  return {
    calls: nowAt(calls, ids, limit).calls.map((call) =>
      ids.includes(call.id) ? { ...call, ...more } : call,
    ),
    requests: asks,
    projects: projects.map((project) => ({
      ...project,
      waiting: asks.filter((request) => request.project === project.id).length,
    })),
  };
}

/** The conversations once the host tells of this limit, or that they went on: null. */
export const nowAt = (
  calls: readonly Call[],
  ids: readonly string[],
  limit: Limit | null,
): { calls: Call[] } => ({
  calls: calls.map((call) =>
    ids.includes(call.id) ? withReach({ ...call, state: limit ? "idle" : "working", limit }) : call,
  ),
});
