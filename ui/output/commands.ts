// The commands of a step, as its events tell of them (docs/inside.md section 10). Pure: no React, no
// DOM.
import type { AppEvent, Call } from "../../shared/app.ts";
import { endOf, endsOf } from "../pro/timeline/calc/index.ts";

/** How a command stands. `ended`: it is over, and nobody told how it went. */
export type Stands = "running" | "passed" | "failed" | "denied" | "ended";

export interface Command {
  /** Its event, by which its output is read. */
  id: number;
  /** One line of it, as the host tells it. */
  text: string;
  at: number;
  /** How it stood at the moment that is shown. */
  stands: Stands;
  /** Whether it runs now: the output is read from the record as it is now, at an earlier moment too. */
  runs: boolean;
  /** Another value when its end was told: its output is then another one. */
  end: string;
}

const isCommand = ({ kind }: AppEvent): boolean => kind === "run" || kind === "check";

/** The command itself. A check that was stopped has words of the host around it. */
function textOf({ text: { args, text } }: AppEvent): string {
  const own = args["command"] ?? args["text"];
  return typeof own === "string" ? own : text;
}

function standsOf({ ok, denied }: AppEvent, goesOn: boolean): Stands {
  if (denied) return "denied";
  if (goesOn) return "running";
  if (ok === null) return "ended";
  return ok ? "passed" : "failed";
}

/**
 * The commands among these events, the newest first. `at` null is now; at an earlier moment they are
 * those that had begun, each as it stood then.
 */
export function commandsOf(
  events: readonly AppEvent[],
  calls: readonly Call[],
  at: number | null = null,
): Command[] {
  const ends = endsOf(calls);
  return events
    .filter((event) => isCommand(event) && (at === null || event.at <= at))
    .sort((a, b) => b.at - a.at || b.id - a.id)
    .map((event) => {
      const end = endOf(event, ends);
      const runs = end === Infinity;
      return {
        ...{ id: event.id, text: textOf(event), at: event.at, runs },
        stands: standsOf(event, at === null ? runs : end > at),
        end: runs ? "" : `${end} ${event.ok}`,
      };
    });
}

/**
 * The commands that are shown: the newest `most`, and all when that was asked for. One whose output is
 * open stays while newer ones come, so that nothing is taken from under the eyes of who reads it.
 */
export const shownOf = (
  commands: readonly Command[],
  most: number,
  isAll: boolean,
  open: ReadonlySet<number>,
): readonly Command[] =>
  isAll ? commands : commands.filter(({ id }, i) => i < most || open.has(id));
