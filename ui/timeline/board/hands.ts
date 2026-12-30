// The pointer and the wheel on the time board and on the three rows below it
// (docs/design/canvas-timeline/SPEC.md 8.2): dragging moves the time, Ctrl and the wheel zoom round the
// pointer, the wheel sideways moves, the line and the ruler show an earlier moment. They only say what
// was done, at most once in a picture.

export interface Hands {
  /** The time was taken hold of: from here on `pan` counts. */
  hold: () => void;
  /** It was moved by so many px since then, to the right. */
  pan: (dx: number) => void;
  /** The wheel moved the time by so many px, to later. */
  roll: (dx: number) => void;
  /** The wheel turned by so many px with Ctrl, over the place `x`. */
  zoom: (turn: number, x: number) => void;
  /** The line was taken hold of. Returns what shows the moment of a place. */
  line: () => (x: number) => void;
  /** The time is at rest again. */
  rest: () => void;
  /** Whether the rows scroll, so that the wheel is theirs. */
  scrolls: () => boolean;
}

/** A press that moves less is a click. */
const SLIP = 3;
/** The height of a line and of a page, for a wheel that counts in them. */
const UNIT = [1, 16, 400];
/** The wheel says nothing of its end. */
const REST_MS = 160;

/** What moves the line, itself or the ruler, and what is pressed for itself. */
const LINE = "[data-line]";
const RULER = "[data-ruler]";
const OWN = "button";

/** Listens on `box`; the places are px from its left edge. Returns how to stop. */
export function watchHands(box: HTMLElement, hands: Hands): () => void {
  let from: { x: number; y: number; show: ((x: number) => void) | null } | null = null;
  let drags = false;
  /** The click that ends a drag opens nothing. */
  let swallow = false;
  let resting: ReturnType<typeof setTimeout> | undefined;

  const stopResting = () => {
    clearTimeout(resting);
    resting = undefined;
  };

  /** What is to be done in the next picture. A mouse says more places than the screen shows. */
  let next: (() => void) | null = null;
  let frame = 0;
  const arrive = () => {
    cancelAnimationFrame(frame);
    const go = next;
    next = null;
    go?.();
  };
  const plan = (go: () => void) => {
    if (next === null) frame = requestAnimationFrame(arrive);
    next = go;
  };

  /** Asked for when something begins: the browser has to lay out what was drawn before it answers. */
  let left = 0;
  const xOf = ({ clientX }: MouseEvent) => clientX - left;
  const isOn = (target: EventTarget | null, what: string) =>
    target instanceof Element && target.closest(what) !== null;
  /** The bar that scrolls the rows moves them, not the time. */
  const isOnBar = ({ target, offsetX }: PointerEvent) =>
    target instanceof HTMLElement &&
    target.dataset.scrolls !== undefined &&
    offsetX > target.clientWidth;

  const press = (event: PointerEvent) => {
    swallow = false;
    if (event.button !== 0 || !event.isPrimary || isOnBar(event) || isOn(event.target, OWN)) return;
    const isRuler = isOn(event.target, RULER);
    const show = isRuler || isOn(event.target, LINE) ? hands.line() : null;
    left = box.getBoundingClientRect().left;
    from = { x: event.clientX, y: event.clientY, show };
    drags = false;
    if (isRuler) show?.(xOf(event));
    if (show) box.setPointerCapture(event.pointerId);
  };
  const slide = (event: PointerEvent) => {
    if (!from) return;
    const dx = event.clientX - from.x;
    if (!drags) {
      if (Math.abs(dx) + Math.abs(event.clientY - from.y) <= SLIP) return;
      drags = swallow = true;
      if (!from.show) {
        box.setPointerCapture(event.pointerId);
        stopResting();
        hands.hold();
      }
    }
    const { show } = from;
    plan(show ? () => show(xOf(event)) : () => hands.pan(dx));
  };
  const release = () => {
    if (!from) return;
    arrive();
    if (drags && !from.show) hands.rest();
    from = null;
    drags = false;
  };
  const click = (event: MouseEvent) => {
    if (!swallow) return;
    swallow = false;
    event.preventDefault();
    event.stopPropagation();
  };

  let turned = { zoom: 0, roll: 0, x: 0 };
  const wheel = (event: WheelEvent) => {
    const unit = UNIT[event.deltaMode] ?? 1;
    const [across, down] = [event.deltaX * unit, event.deltaY * unit];
    const isZoom = event.ctrlKey || event.metaKey;
    const roll =
      Math.abs(across) > Math.abs(down) ? across : event.shiftKey || !hands.scrolls() ? down : 0;
    if (!isZoom && roll === 0) return;
    event.preventDefault();
    if (from) return;
    if (resting === undefined) left = box.getBoundingClientRect().left;
    if (next === null) turned = { zoom: 0, roll: 0, x: 0 };
    turned = {
      zoom: turned.zoom + (isZoom ? down : 0),
      roll: turned.roll + (isZoom ? 0 : roll),
      x: xOf(event),
    };
    plan(() => {
      if (turned.zoom !== 0) hands.zoom(turned.zoom, turned.x);
      if (turned.roll !== 0) hands.roll(turned.roll);
    });
    stopResting();
    resting = setTimeout(() => {
      resting = undefined;
      hands.rest();
    }, REST_MS);
  };

  box.addEventListener("pointerdown", press);
  box.addEventListener("pointermove", slide);
  box.addEventListener("pointerup", release);
  box.addEventListener("pointercancel", release);
  box.addEventListener("click", click, true);
  box.addEventListener("dblclick", click, true);
  box.addEventListener("wheel", wheel, { passive: false });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(resting);
    box.removeEventListener("pointerdown", press);
    box.removeEventListener("pointermove", slide);
    box.removeEventListener("pointerup", release);
    box.removeEventListener("pointercancel", release);
    box.removeEventListener("click", click, true);
    box.removeEventListener("dblclick", click, true);
    box.removeEventListener("wheel", wheel);
  };
}
