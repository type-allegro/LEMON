// Where the timeline stands (docs/desktop.md section 12.5): which stretch of time is on screen, what
// the list of events leaves out, and what the buttons, the keys and the pointer do with the time that
// is shown. It stays when the tab or the mode changes and begins anew with another project.
import { create } from "zustand";
import { useView } from "../../state/view.ts";
import { readBack, useRecorded } from "../data/recorded.ts";
import { play, showAt, usePro } from "../state.ts";
import {
  NARROW_PER_PX,
  firstScale,
  following,
  kept,
  moveBy,
  moved,
  resized,
  resumed,
  showing,
  stepped,
  timeAt,
  toLive,
  xOf,
  zoomBy,
  zoomTo,
  type EventKind,
  type HeadStep,
  type Scale,
  type Who,
} from "./calc/index.ts";
import { currentMoment } from "./moment.ts";

export interface Stage {
  /** Null until the width of the tracks is known. */
  scale: Scale | null;
  /** The person zoomed or moved: from then on the stretch of time is theirs. */
  own: boolean;
  /** The filters of the list, null for everything. */
  who: Who | null;
  kind: EventKind | null;
}

const FIRST: Stage = { scale: null, own: false, who: null, kind: null };
export const useStage = create<Stage>(() => FIRST);

export const filterWho = (who: Who | null): void => useStage.setState({ who });
export const filterKind = (kind: EventKind | null): void => useStage.setState({ kind });

/** At an earlier time the picture stands still, also when now is on screen: only live it moves on. */
const put = (scale: Scale): void =>
  useStage.setState({ scale: usePro.getState().at === null ? scale : { ...scale, live: null } });

/** Changes the scale once there is one. */
const change = (to: (scale: Scale, now: number) => Scale): void => {
  const { scale } = useStage.getState();
  if (scale) put(to(scale, currentMoment()));
};

const firstAt = (now: number): number => useRecorded.getState().model.events[0]?.at ?? now;

/** How much time a pixel usually is at first, in this window. */
let usual: number | undefined;

/** The scale nobody has touched yet. */
function untouched(width: number, now: number): Scale {
  const { model, from } = useRecorded.getState();
  // While older events are missing, the oldest that is here is not the first.
  const first = from === null ? (model.events[0]?.at ?? null) : null;
  return firstScale(width, first, now, usual);
}

/**
 * Has room for everything that happened until the person zooms or moves (section 12.5). Whoever looks
 * at an earlier time is not disturbed.
 */
export function makeRoom(): void {
  const { scale, own } = useStage.getState();
  if (!scale || own || usePro.getState().at !== null) return;
  const next = untouched(scale.width, currentMoment());
  if (next.perPx !== scale.perPx) put(next);
}

/** The tracks have this width now. */
export function setWidth(width: number, narrow: boolean): void {
  usual = narrow ? NARROW_PER_PX : undefined;
  const { scale } = useStage.getState();
  if (width <= 0 || scale?.width === width) return;
  const now = currentMoment();
  const { at } = usePro.getState();
  if (scale) return put(resized(scale, width, now));
  const start = untouched(width, now);
  put(at === null ? start : showing(start, at, now));
}

/** What the person does with the stretch of time. */
const choose: typeof change = (to) => {
  if (useStage.getState().scale) useStage.setState({ own: true });
  change(to);
};

export const pan = (px: number): void =>
  choose((scale, now) => moveBy(scale, px, firstAt(now), now));

/** The moment under `x` stays; without one that of the line of time, or of the middle. */
export function zoom(factor: number, x?: number): void {
  choose((scale, now) => zoomBy(scale, x ?? heldBy(scale, now), factor, now));
}
export function zoomPartTo(part: number): void {
  choose((scale, now) => zoomTo(scale, part, heldBy(scale, now), now));
}
function heldBy(scale: Scale, now: number): number {
  const x = xOf(kept(scale, now), usePro.getState().at ?? now);
  return x >= 0 && x <= scale.width ? x : scale.width / 2;
}

// ---- the time that is shown -------------------------------------------------------------------

/** Between these two moments of the line lies less than the eye sees. */
const NOW_PX = 3;

/** The line of time was moved to `x`: to now, or to an earlier time. */
export function dragTo(x: number): void {
  const { scale } = useStage.getState();
  if (!scale) return;
  const now = currentMoment();
  const view = kept(scale, now);
  const at = Math.round(timeAt(view, Math.min(Math.max(x, 0), view.width)));
  const next = now - at <= NOW_PX * view.perPx ? null : at;
  if (next !== usePro.getState().at || usePro.getState().playing) showAt(next);
}

/** The first event is asked for and not here yet: the line goes on to it as older ones come. */
let toFirst: number | null = null;

/** By an event, to the first one or to now. */
export function go(step: HeadStep): void {
  if (step === "now") return goLive();
  const { model, from } = useRecorded.getState();
  const { at } = usePro.getState();
  const next = stepped(model, at, step);
  showAt(next);
  if (from === null || next === null) return;
  if (step === "first") {
    toFirst = next;
    readBack(-Infinity);
  } else if (step === "previous" && next === at) readBack(from - 1);
}
/** By a stretch of time. */
export function goBy(ms: number): void {
  const { model } = useRecorded.getState();
  showAt(moved(model, usePro.getState().at, ms, currentMoment()));
}
/** Now, at its usual place in the picture. */
export function goLive(): void {
  showAt(null);
  change(toLive);
}
/** While live the present minute is held; at an earlier time the line runs or stands. */
export function playOrPause(): void {
  const { at, playing } = usePro.getState();
  if (at === null) showAt(currentMoment());
  else play(!playing);
}

// Whoever changed the time that is shown, the picture has it on screen.
usePro.subscribe(({ at, playing }, before) => {
  if (at !== toFirst) toFirst = null;
  if (at === before.at) return;
  change((scale, now) => {
    if (at === null) return resumed(scale, now);
    const view = showing(scale, at, now);
    return playing ? following(view, at) : view;
  });
});
useRecorded.subscribe(({ model, from }, before) => {
  if (toFirst === null || model === before.model) return;
  const first = model.events[0]?.at ?? toFirst;
  if (from === null) toFirst = null;
  if (first === usePro.getState().at) return;
  if (toFirst !== null) toFirst = first;
  showAt(first);
});
useView.subscribe((now, before) => {
  if (now.project === before.project) return;
  const { scale } = useStage.getState();
  // The events of this project come later, and `makeRoom` with them.
  const start = scale && firstScale(scale.width, null, currentMoment(), usual);
  useStage.setState({ ...FIRST, scale: start }, true);
});
