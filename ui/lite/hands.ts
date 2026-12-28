// The pointer, the wheel and the fingers on the map (docs/desktop.md 11.4). They only say what was
// done: how far the map was dragged, and by how much it was zoomed at which point.
import type { Point } from "./map/shape.ts";

export interface Hands {
  pan: (dx: number, dy: number) => void;
  zoom: (by: number, at: Point) => void;
}

/** A press that moves less is a click. */
const SLIP = 4;
/** How much a turn of the wheel zooms: a notch of 100 about 16%. A pinch turns it much less. */
const WHEEL = 0.0015;
const PINCH = 0.01;
/** The height of a line and of a page, for a wheel that counts in them. */
const UNIT = [1, 16, 400];

const between = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Whether something under the pointer can still be scrolled that way, such as a long list of tasks. */
function scrolls(target: EventTarget | null, map: HTMLElement, by: number): boolean {
  for (
    let at = target instanceof Element ? target : null;
    at && at !== map;
    at = at.parentElement
  ) {
    const room = at.scrollHeight - at.clientHeight;
    if (room <= 1 || !/auto|scroll/.test(getComputedStyle(at).overflowY)) continue;
    if (by > 0 ? at.scrollTop < room - 1 : at.scrollTop > 0) return true;
  }
  return false;
}

/** Listens on the map. Returns how to stop. */
export function watchHands(map: HTMLElement, hands: Hands): () => void {
  /** Where each finger or the pressed button is. */
  const down = new Map<number, Point>();
  let drags = false;
  /** The click that ends a drag opens nothing. */
  let swallow = false;

  const placeOf = ({ clientX, clientY }: MouseEvent): Point => {
    const { left, top } = map.getBoundingClientRect();
    return { x: clientX - left, y: clientY - top };
  };

  const press = (event: PointerEvent) => {
    if (event.button !== 0) return;
    if (down.size === 0) drags = swallow = false;
    down.set(event.pointerId, placeOf(event));
  };
  const slide = (event: PointerEvent) => {
    const from = down.get(event.pointerId);
    if (!from) return;
    const to = placeOf(event);
    if (!drags) {
      if (down.size === 1 && Math.hypot(to.x - from.x, to.y - from.y) < SLIP) return;
      drags = swallow = true;
      for (const id of down.keys()) map.setPointerCapture(id);
      map.dataset.drags = "";
    }
    const other = [...down].find(([id]) => id !== event.pointerId)?.[1];
    down.set(event.pointerId, to);
    if (!other) return hands.pan(to.x - from.x, to.y - from.y);
    const [before, after] = [between(from, other), between(to, other)];
    const [was, is] = [from, to].map((point) => Math.hypot(point.x - other.x, point.y - other.y));
    hands.pan(after.x - before.x, after.y - before.y);
    if (was! > 0 && is! > 0) hands.zoom(is! / was!, after);
  };
  const release = (event: PointerEvent) => {
    down.delete(event.pointerId);
    if (down.size === 0) delete map.dataset.drags;
  };
  const click = (event: MouseEvent) => {
    if (!swallow) return;
    swallow = false;
    event.preventDefault();
    event.stopPropagation();
  };
  const wheel = (event: WheelEvent) => {
    const by = event.deltaY * (UNIT[event.deltaMode] ?? 1);
    // The browser says a pinch on a touchpad as a wheel with Ctrl.
    if (!event.ctrlKey && scrolls(event.target, map, by)) return;
    event.preventDefault();
    if (by !== 0) hands.zoom(Math.exp(-by * (event.ctrlKey ? PINCH : WHEEL)), placeOf(event));
  };

  map.addEventListener("pointerdown", press);
  map.addEventListener("pointermove", slide);
  map.addEventListener("pointerup", release);
  map.addEventListener("pointercancel", release);
  map.addEventListener("click", click, true);
  map.addEventListener("wheel", wheel, { passive: false });
  return () => {
    map.removeEventListener("pointerdown", press);
    map.removeEventListener("pointermove", slide);
    map.removeEventListener("pointerup", release);
    map.removeEventListener("pointercancel", release);
    map.removeEventListener("click", click, true);
    map.removeEventListener("wheel", wheel);
  };
}
