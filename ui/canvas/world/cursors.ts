// Where the cursors of the agents stand (docs/canvas-timeline.md section 12): one for each
// conversation that is there, on the step of its newest event.
import type { AppEvent, CallId } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import type { SceneCall, SceneStep } from "../../scene/types.ts";
import { bottom, right, type Layout } from "./layout.ts";

export interface At {
  call: CallId;
  agent: Tool;
  x: number;
  y: number;
  /** It works: it does not wait, and is at no usage limit. */
  works: boolean;
}

/** Up to this width a block has its cursor further to the left. */
const NARROW = 150;
const PLACE = { narrow: 0.56, wide: 0.64 };
/**
 * How far above the lower edge. A block that waits says at its lower edge for how long: there the name
 * hangs below the block, or stands in the room that is left where the block beside it is higher.
 */
const ABOVE = { plain: 26, waits: 10, hasRoom: 44 };
const ROOM = 36;
/** The arrow with its name takes about so much; another one on the same block stands beside it. */
const SIZE = { w: 92, h: 30 };

export function cursorsOf(
  calls: readonly SceneCall[],
  steps: readonly SceneStep[],
  deeds: readonly AppEvent[],
  { blocks, own: heights }: Pick<Layout, "blocks" | "own">,
  /** The steps at which two answers are asked about: nobody works there. */
  asked: ReadonlySet<string>,
): At[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const isHeld = (step: SceneStep | undefined): step is SceneStep =>
    step !== undefined && (step.look === "doing" || step.look === "waiting");
  const taken = new Map<string, number>();
  return calls.flatMap(({ id, agent, state, limit, step: on, place }) => {
    // Nobody knows what a conversation of a paired computer that is away does now.
    if (state === "ended" || (place?.away ?? null) !== null) return [];
    const own = byId.get(on ?? "");
    const deed = deeds.findLast(({ call, step }) => call === id && step !== null);
    const last = byId.get(deed?.step ?? "");
    // It began its step after what it did last, or waits there: then it is there and not where it was.
    const isLater = own && (own.look === "waiting" || (own.started ?? 0) > (deed?.at ?? 0));
    const step = isHeld(last) && !(isHeld(own) && isLater) ? last : own;
    const box = step && blocks.get(step.id);
    if (!isHeld(step) || !box || asked.has(step.id)) return [];
    const before = taken.get(step.id) ?? 0;
    taken.set(step.id, before + 1);
    const isNarrow = box.w <= NARROW;
    const waits = step.look === "waiting";
    const x = Math.round(box.x + box.w * (isNarrow ? PLACE.narrow : PLACE.wide));
    const hasRoom = box.h - (heights.get(step.id) ?? box.h) >= ROOM;
    const above = !waits ? ABOVE.plain : hasRoom ? ABOVE.hasRoom : ABOVE.waits;
    const y = Math.round(bottom(box) - above);
    // The next ones stand to the left of the first, and below each other in a block without the room.
    const places = Math.max(1, Math.floor((x - box.x) / SIZE.w) + 1);
    return [
      {
        ...{ call: id, agent, works: !waits && limit === null },
        x: Math.min(x, right(box)) - (before % places) * SIZE.w,
        y: y + Math.floor(before / places) * SIZE.h,
      },
    ];
  });
}
