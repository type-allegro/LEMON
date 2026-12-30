// How an output stands in the place around it: the tab and the card of a step scroll, and the output
// scrolls in a box of its own inside them.

/** What is left free above and below what was brought into view. */
const FREE = 8;
/** The height of a line, and the most and the fewest lines a box shows at once (output.css). */
const LINE = 21;
const MOST = 16;
const FEWEST = 5;

/** The nearest box around it that scrolls. */
export function scrollerOf(element: Element): HTMLElement | null {
  let box = element.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  return box;
}

/**
 * So many lines that `row`, in which the box stands, fits into a place of this height: where the box
 * is higher than its place, the newest lines and the command are not to be seen together.
 */
export const linesFor = (place: number, row: number, box: number): number => {
  const over = row + 2 * FREE - place;
  return over <= 0 ? MOST : Math.max(FEWEST, Math.min(MOST, Math.floor((box - over) / LINE)));
};

/** Gives the box of an output the lines its place has room for. */
export function fit(box: HTMLElement, row: Element, place: HTMLElement): void {
  // A place without a height of its own, as the card, grows with the box as far as it can.
  box.style.removeProperty("--out-lines");
  const { height } = row.getBoundingClientRect();
  box.style.setProperty(
    "--out-lines",
    String(linesFor(place.clientHeight, height, box.clientHeight)),
  );
}

/**
 * Moves the nearest box that scrolls so far that all of `element` is in it, or its beginning where it
 * is higher than the box. `scrollIntoView` would move every box around that one too, also one that
 * finds its own place a moment later, as the card of a step does.
 */
export function bringDown(element: Element): void {
  const box = scrollerOf(element);
  if (!box) return;
  const [own, frame] = [element.getBoundingClientRect(), box.getBoundingClientRect()];
  const below = own.bottom + FREE - frame.bottom;
  if (below > 0) box.scrollTop += Math.min(below, own.top - frame.top - FREE);
}
