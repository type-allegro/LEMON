// What the view of a request shows (docs/canvas-timeline.md section 9, SPEC.md 8.4): the request, what
// its conversation did, and what is expected once it is allowed. What nobody can say is null.
import { useMemo } from "react";
import type { AppRequest, CallId, ToolDetail } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import type { SceneClip } from "../../scene/clips.ts";
import type { Scene } from "../../scene/types.ts";
import { useClips, usePastScene, useScene } from "../../scene/use.ts";
import { useData } from "../../state/data.ts";
import { useHostReady } from "../../state/shell.ts";
import type { Piece } from "../board/pieces.ts";
import { useGroups } from "../board/useGroups.ts";
import { aheadOf, lanesOf } from "./lay.ts";

/** A request to allow, with its parts. */
export interface Asked {
  request: AppRequest;
  detail: ToolDetail;
}

/** The request of the view while it is open: null for one that ended and for one of another kind. */
export function useAsked(id: string | null): Asked | null {
  const request = useData(
    ({ requests }) => requests.find((one) => one.id === id && one.state === "open") ?? null,
  );
  return useMemo(() => {
    const { detail } = request ?? {};
    return request && detail?.kind === "tool" ? { request, detail } : null;
  }, [request]);
}

export interface Answered {
  /** The last moment that is known of what is shown. */
  now: number;
  /** An earlier moment is looked at, or the host is away: nothing is expected and nothing is answered. */
  isHeld: boolean;
  /** The whole minutes it waits now, 0 at an earlier moment, and the names of the steps that wait for the answer. */
  minutes: number;
  waiting: readonly string[];
  /** What the conversation did, with the piece of its wait. */
  past: readonly Piece[];
  /** The lanes of the first row: `past` and what is expected. */
  lanes: readonly (readonly Piece[])[];
  /** The end of the plan if it is allowed now. */
  end: number | null;
  /** The agent whose estimates the times are, null for those of several and of nobody that is known. */
  by: Tool | null;
}

const NO_CLIPS: readonly SceneClip[] = [];
const EMPTY: Pick<Scene, "at" | "steps" | "calls" | "changed"> = {
  ...{ at: 0, steps: [], calls: [], changed: null },
};

/** A press on a piece opens nothing here, and there is one request alone: it needs no number. */
const bare = (piece: Piece): Piece => ({ ...piece, step: null, number: null });

/** The agent who said how long the steps take that are left, when it is one. */
function estimatesOf({ steps, calls, end }: Scene): Tool | null {
  const agents = steps.flatMap(({ id, by }) =>
    end && id in end.steps ? [calls.find((call) => call.id === by.conversation)?.agent] : [],
  );
  const [first] = agents;
  return first !== undefined && agents.every((agent) => agent === first) ? first : null;
}

export function useAnswered({ request }: Asked, at: number | null): Answered | null {
  const { id } = request;
  const isReady = useHostReady();
  const isHeld = at !== null || !isReady;
  const scene = useScene("events");
  const then = usePastScene(at);
  const done = useClips(at)?.done ?? NO_CLIPS;

  const asked = scene?.requests.find((one) => one.id === id);
  // A request that no conversation is named for belongs to the first one of its step.
  const call: CallId | null =
    request.call ?? scene?.steps.find((step) => step.id === request.step)?.calls[0] ?? null;
  const agent = scene?.calls.find((one) => one.id === call)?.agent ?? request.agent;
  const rows = useMemo(
    () =>
      call === null
        ? []
        : [
            {
              id: `ask:${call}`,
              rows: [
                {
                  ...{ id: call, call, agent, expected: [] },
                  done: done.filter((clip) => clip.call === call),
                },
              ],
            },
          ],
    [call, agent, done],
  );
  const shown = at === null ? scene : then;
  const groups = useGroups(rows, (shown ?? EMPTY) as Scene);
  const past = useMemo(
    () => (groups[0]?.lanes[0]?.pieces ?? []).filter(({ look }) => look !== "dropped").map(bare),
    [groups],
  );
  if (!scene || !shown) return null;

  const end = isHeld ? null : (scene.end?.answered[id] ?? null);
  const blocks = asked?.blocks ?? [];
  const steps = request.step === null ? blocks : [request.step, ...blocks];
  const ahead = isHeld ? [] : aheadOf(scene, steps, end);
  return {
    ...{ now: shown.at, isHeld, past, end },
    minutes: at === null ? (asked?.minutes ?? 0) : 0,
    waiting: blocks.flatMap((step) => scene.steps.find((one) => one.id === step)?.name ?? []),
    lanes: lanesOf(
      past,
      ahead.map((one) => ({ ...one, piece: bare(one.piece) })),
      call,
    ),
    by: estimatesOf(scene),
  };
}
