// The pointer and the wheel on the tracks (docs/desktop.md section 12.5): the wheel zooms at the
// pointer, with Shift or sideways it moves, dragging the ground moves, dragging the line of time shows
// an earlier time. They only say what was done.

export interface Hands {
  /** The picture was moved by so many pixels, to the right and down. */
  pan: (dx: number, dy: number) => void;
  /** `factor` 2 shows twice as much time; the moment under `x` stays. */
  zoom: (factor: number, x: number) => void;
  /** Where the line of time stands. */
  lineAt: () => number;
  /** The line of time was taken to `x`. */
  line: (x: number) => void;
}

/** A press that moves less is a click. */
const SLIP = 4;
/** How much a turn of the wheel zooms, as on the maps: a notch of 100 about 16%. */
const WHEEL = 0.0015;
const PINCH = 0.01;
/** The height of a line and of a page, for a wheel that counts in them. */
const UNIT = [1, 16, 400];

/** What moves the line: itself, and the axis it stands on. */
const LINE = "[data-line]";
const AXIS = "[data-axis]";
/** The names of the tracks. The wheel scrolls them. */
const NAMES = "[data-names]";

/**
 * Listens on `box`, whose picture begins `left()` pixels from its left edge. Returns how to stop.
 */
export function watchHands(box: HTMLElement, left: () => number, hands: Hands): () => void {
  let from: { x: number; y: number; line: boolean; beside: number } | null = null;
  let drags = false;
  /** The click that ends a drag opens nothing. */
  let swallow = false;

  /**
   * Where the line goes in the next frame. The mouse says more places than the screen shows, and all of
   * Pro is drawn anew for each time of the line.
   */
  let goal: number | null = null;
  let frame = 0;
  const arrive = () => {
    cancelAnimationFrame(frame);
    const x = goal;
    goal = null;
    if (x !== null) hands.line(x);
  };
  const lead = (x: number) => {
    if (goal === null) frame = requestAnimationFrame(arrive);
    goal = x;
  };

  const isOn = (target: EventTarget | null, what: string) =>
    target instanceof Element && target.closest(what) !== null;
  const xOf = ({ clientX }: MouseEvent) => clientX - box.getBoundingClientRect().left - left();

  /** The bar that scrolls the tracks moves them, not the time. */
  const isOnBar = ({ target, offsetX }: PointerEvent) =>
    target instanceof HTMLElement &&
    target.dataset.scrolls !== undefined &&
    offsetX > target.clientWidth;

  const press = (event: PointerEvent) => {
    swallow = false;
    if (event.button !== 0 || !event.isPrimary || isOn(event.target, NAMES)) return;
    if (isOnBar(event)) return;
    const line = isOn(event.target, LINE);
    const axis = isOn(event.target, AXIS);
    // The line keeps its distance from the pointer that took it. The axis brings it under the pointer.
    const beside = line ? xOf(event) - hands.lineAt() : 0;
    from = { x: event.clientX, y: event.clientY, line: line || axis, beside };
    drags = line || axis;
    if (drags) box.setPointerCapture(event.pointerId);
    if (axis) hands.line(xOf(event));
  };
  const slide = (event: PointerEvent) => {
    if (!from) return;
    const { x, y } = from;
    if (!drags) {
      if (Math.hypot(event.clientX - x, event.clientY - y) < SLIP) return;
      drags = swallow = true;
      box.setPointerCapture(event.pointerId);
      box.dataset.drags = "";
    }
    if (from.line) {
      if (event.clientX !== x) lead(xOf(event) - from.beside);
    } else hands.pan(event.clientX - x, event.clientY - y);
    from = { ...from, x: event.clientX, y: event.clientY };
  };
  const release = () => {
    arrive();
    from = null;
    drags = false;
    delete box.dataset.drags;
  };
  const click = (event: MouseEvent) => {
    if (!swallow) return;
    swallow = false;
    event.preventDefault();
    event.stopPropagation();
  };
  const wheel = (event: WheelEvent) => {
    const unit = UNIT[event.deltaMode] ?? 1;
    const across = (event.deltaX || (event.shiftKey ? event.deltaY : 0)) * unit;
    const down = event.deltaY * unit;
    if (!event.ctrlKey && (event.shiftKey || Math.abs(across) > Math.abs(down))) {
      event.preventDefault();
      if (across !== 0) hands.pan(-across, 0);
      return;
    }
    if (!event.ctrlKey && isOn(event.target, NAMES)) return;
    event.preventDefault();
    // The browser says a pinch on a touchpad as a wheel with Ctrl.
    if (down !== 0) hands.zoom(Math.exp(down * (event.ctrlKey ? PINCH : WHEEL)), xOf(event));
  };

  box.addEventListener("pointerdown", press);
  box.addEventListener("pointermove", slide);
  box.addEventListener("pointerup", release);
  box.addEventListener("pointercancel", release);
  box.addEventListener("click", click, true);
  box.addEventListener("wheel", wheel, { passive: false });
  return () => {
    cancelAnimationFrame(frame);
    box.removeEventListener("pointerdown", press);
    box.removeEventListener("pointermove", slide);
    box.removeEventListener("pointerup", release);
    box.removeEventListener("pointercancel", release);
    box.removeEventListener("click", click, true);
    box.removeEventListener("wheel", wheel);
  };
}
