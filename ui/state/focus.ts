// The focus is never lost (docs/desktop.md section 15.4). A request ends under the hands, a panel is
// folded, a row goes away, a button gives way to the next one: then the browser puts the focus on the
// page itself, and the next key begins at the title bar. Here it goes on where the person was.

/** What a layer has in it is no place of the window: the focus goes back from there. */
const LAYER = "[role=dialog], [role=alertdialog], [role=menu]";
const REGION = "[data-region]";
/** The card of a request takes the focus itself: nobody chose the button that would come next. */
const CARD = "article[data-request]";
const ANSWER = ".ui-button-answer, .ui-button-main";
const CONTROL =
  'button, input, textarea, select, a[href], [tabindex]:not([tabindex="-1"], [data-radix-focus-guard])';
/** A layer that closes and an answer that was given put the focus somewhere themselves. */
const MOMENT_MS = 60;

let byKeys = true;
/** Whether the keys were used last, and not the pointer. */
export const isByKeys = (): boolean => byKeys;

/** The last place of the focus that was in no layer. */
let under: Place | null = null;

/**
 * Gives the focus back to what had it before a layer. Only for the keys it is marked: the browser
 * would draw its ring after a press as well, because a menu never lets its button have the focus.
 */
export function giveBack(element: HTMLElement): void {
  // A dialog that the menu opened keeps the focus, and gives it back to the same place.
  if (!element.closest(LAYER)) under = placeOf(element);
  element.focus({ preventScroll: true, focusVisible: byKeys });
}

/**
 * Where the focus goes from a dialog that closes: to what had it before. When a menu opened it, that
 * was an entry which is gone by now, and it goes to where the menu gave it.
 */
export function goBack(before: Element | null): void {
  if (before instanceof HTMLElement && canKeep(before)) return giveBack(before);
  // In a dialog below this one `startFocus` finds the place.
  if (under && canKeep(under.element) && !document.querySelector(LAYER)) giveBack(under.element);
}

interface Place {
  element: HTMLElement;
  /** What held it, from the inside out, and which child it was there. */
  held: readonly { by: Element; at: number }[];
  /** Its region among all, for when the region goes too. */
  region: number;
  face: string;
}

const isThere = (one: Element): boolean =>
  one.isConnected && !one.closest("[inert]") && one.checkVisibility({ visibilityProperty: true });
/** A button that was pressed and is off now loses the focus too. */
const canKeep = (one: Element): boolean => isThere(one) && !one.matches(":disabled");
const canBeUsed = (one: HTMLElement): boolean => canKeep(one) && one.tabIndex >= 0;
const regions = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>(REGION)].filter(isThere);

const labelOf = (one: Element): string =>
  one.getAttribute("aria-label") ??
  (one instanceof HTMLInputElement || one instanceof HTMLTextAreaElement
    ? (one.labels?.[0]?.textContent ?? "")
    : one.textContent);

/**
 * What it is to a person: its kind, its name, and what it is about. A button of another card or row
 * with the same name is another one. The parts of the window do not count: a narrow one has others.
 */
function faceOf(one: Element): string {
  const about: string[] = [];
  for (let at = one.parentElement; at; at = at.parentElement) {
    const name = at.dataset.request ?? at.getAttribute("aria-label");
    if (name && !at.matches(`${REGION}, [role=tabpanel]`)) about.push(name);
  }
  return [one.tagName, one.getAttribute("role"), labelOf(one), ...about].join("\n");
}

function placeOf(element: HTMLElement): Place {
  const held: { by: Element; at: number }[] = [];
  for (let one: Element = element; one.parentElement; one = one.parentElement)
    held.push({ by: one.parentElement, at: [...one.parentElement.children].indexOf(one) });
  const region = regions().findIndex((one) => one.contains(element));
  return { element, held, region, face: faceOf(element) };
}

const controlsIn = (box: Element): HTMLElement[] =>
  [...box.querySelectorAll<HTMLElement>(CONTROL)].filter(canBeUsed);

/** Where a region is entered: at its chosen tab, else at its first control. */
export const entryOf = (region: HTMLElement): HTMLElement => {
  const all = controlsIn(region);
  return all.find((one) => one.matches('[role=tab][aria-selected="true"]')) ?? all[0] ?? region;
};

/** The control that follows the place it had, else the one before it. */
function besides({ held }: Place): HTMLElement | null {
  for (const { by, at } of held) {
    if (!isThere(by)) continue;
    const all = controlsIn(by);
    const from = by.children[at];
    const next = all.find(
      (one) =>
        from &&
        (from.contains(one) ||
          (from.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0),
    );
    const near = next ?? all.at(-1);
    if (near) return near;
    // A dialog whose buttons are all off has the focus itself.
    if (by.matches(LAYER)) return by as HTMLElement;
    // A part without a control has the focus itself, and Tab goes on from there. A screen that is
    // still on its way has no part yet, and what stands around it is no place to go.
    if (by.matches(REGION)) return by as HTMLElement;
    if (by.matches("main")) return regions().find((one) => by.contains(one)) ?? null;
  }
  return null;
}

function nearest(place: Place): HTMLElement | null {
  const again = [...document.querySelectorAll<HTMLElement>(place.element.tagName)].find(
    (one) => canBeUsed(one) && faceOf(one) === place.face,
  );
  if (again) return again;
  const all = regions();
  const isGone = !place.held.some(({ by }) => by.matches(REGION) && isThere(by));
  // A panel was folded: the one that took its room, or the one before it.
  const region = all[Math.min(place.region, all.length - 1)];
  const near = place.region >= 0 && isGone && region ? entryOf(region) : besides(place);
  const card = near?.closest<HTMLElement>(CARD);
  const isIn = place.held.some(({ by }) => by === card);
  return card && (!isIn || near?.matches(ANSWER)) ? card : near;
}

/** Keeps the focus in the window. Returns how to stop. */
export function startFocus(): () => void {
  let last: Place | null = null;
  under = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const isLost = () => document.activeElement === null || document.activeElement === document.body;
  const find = () => {
    timer = undefined;
    if (!last || !isLost()) return;
    if (canKeep(last.element)) return last.element.focus({ focusVisible: byKeys });
    const isLayerGone = last.element.closest(LAYER) !== null && !last.held.some(isLayerThere);
    const place = isLayerGone ? under : last;
    if (!place) return;
    const next = canKeep(place.element) ? place.element : nearest(place);
    next?.focus({ focusVisible: byKeys });
  };
  const isLayerThere = ({ by }: { by: Element }) => by.matches(LAYER) && isThere(by);

  // The browser takes the focus from a button that went off with the next picture only. What is
  // drawn is not asked here: that would lay the page out with every change of it.
  const watch = new MutationObserver(() => {
    if (!last || timer !== undefined) return;
    const { element } = last;
    if (
      !element.isConnected ||
      element.matches(":disabled") ||
      element.closest("[inert], [hidden]")
    )
      timer = setTimeout(find, MOMENT_MS);
  });
  watch.observe(document, {
    ...{ subtree: true, childList: true },
    ...{ attributes: true, attributeFilter: ["inert", "hidden", "disabled"] },
  });
  const came = ({ target }: FocusEvent) => {
    if (!(target instanceof HTMLElement)) return;
    last = placeOf(target);
    if (!target.closest(LAYER)) under = last;
  };
  // A press on empty ground takes the focus away, and that is what the person wants.
  const pressed = () => {
    last = null;
    byKeys = false;
  };
  const typed = () => {
    byKeys = true;
  };
  document.addEventListener("focusin", came);
  window.addEventListener("pointerdown", pressed, { capture: true });
  window.addEventListener("keydown", typed, { capture: true });
  return () => {
    watch.disconnect();
    clearTimeout(timer);
    document.removeEventListener("focusin", came);
    window.removeEventListener("pointerdown", pressed, { capture: true });
    window.removeEventListener("keydown", typed, { capture: true });
  };
}
