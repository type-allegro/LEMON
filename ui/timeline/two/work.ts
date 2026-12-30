// What the agents of each version did until the question came, for its row and its card.
import { useMemo } from "react";
import type { CallId } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import { callsOf, endOf, type Side } from "../../canvas/two/say.ts";
import type { Asked, Compared } from "../../canvas/two/use.ts";
import { useNow } from "../../base/index.ts";
import type { SceneClip } from "../../scene/clips.ts";
import { useClips, useScene } from "../../scene/use.ts";
import { useData } from "../../state/data.ts";

export interface RowWork {
  side: Side;
  clips: readonly SceneClip[];
  began: number | null;
  ended: number | null;
  /** How long it took, in ms: as the host says it, else from the first to the last clip. */
  took: number | null;
}

export interface Work {
  rows: readonly RowWork[];
  /** The moment at the end of the line: now, or the earlier one that is looked at. */
  now: number;
  /** When the plan came. */
  planned: number | null;
  /** The names of the steps, and the agents of the conversations, by their IDs. */
  steps: Readonly<Record<string, string>>;
  agents: Readonly<Record<CallId, Tool>>;
}

/** The line goes on by this much. */
const EACH_MS = 15_000;
const NONE: readonly SceneClip[] = [];

export function useWork(
  { request }: Asked,
  { work }: Compared,
  sides: readonly Side[],
  at: number | null,
): Work {
  const calls = useData((data) => data.calls);
  const done = useClips(at)?.done ?? NONE;
  const now = useNow((time) => Math.floor(time / EACH_MS) * EACH_MS);
  const known = useScene("events", (scene) => ({
    planned: scene?.plan?.created ?? null,
    steps: Object.fromEntries(scene?.steps.map(({ id, name }) => [id, name]) ?? []),
  }));
  const letters = JSON.stringify(sides.map(({ agent, tools }) => ({ agent, tools })));
  const clips = useMemo(
    () =>
      (JSON.parse(letters) as Pick<Side, "agent" | "tools">[]).map((side) => {
        const own = callsOf(side, work.agents, calls);
        return done.filter(
          ({ kind, call, from }) => kind === "work" && own.includes(call) && from < request.at,
        );
      }),
    [letters, work.agents, calls, done, request.at],
  );
  const rows = sides.map((side, n): RowWork => {
    const own = clips[n] ?? NONE;
    const began = own[0]?.from ?? null;
    const ends = own.map(({ call, to }) => ({ calls: [call], ended: to }));
    const ended = endOf(ends, [...new Set(own.map(({ call }) => call))], request.at);
    // At an earlier moment it may still have been at work: so long until then.
    const until = ended ?? at;
    const sofar = began !== null && until !== null ? until - began : null;
    const took = at !== null && ended === null ? sofar : (side.took ?? sofar);
    return { side, clips: own, began, ended, took };
  });
  const agents = useMemo(
    () => Object.fromEntries(calls.map((one) => [one.id, one.agent])),
    [calls],
  );
  return { rows, now: at ?? Math.max(now, request.at), agents, ...known };
}
