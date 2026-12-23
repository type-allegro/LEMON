import { useId, useLayoutEffect, useRef } from "react";

/**
 * Where the focus was when an overlay opened: the element itself, and the regions around it,
 * nearest first. When the element is gone the focus goes to a stop in the nearest region that is
 * still on the page, never to the page body.
 */
export interface Origin {
  element: Element | null;
  regions: Element[];
  /** A selector for a better place than `element`, tried first when the focus comes back. */
  prefer?: string;
}

const regionSelector =
  "header, nav, aside, footer, main, section[aria-label], [role='tabpanel'], [role='tablist'], [role='toolbar'], [role='region'], [role='group'], [role='application'], form, ul, ol";
const stopSelector =
  "button, [href], input, select, textarea, summary, [tabindex], [role='menuitem']";

/** Overlays that are open, by the ID their content carries in data-return. */
const open = new Map<string, Origin>();

/** The element a menu returns the focus to: its trigger, found through the menu's own label. */
function opener(element: Element): Element | null {
  let at: Element | null = element;
  for (let hops = 0; at && hops < 6; hops += 1) {
    const menu: Element | null = at.closest("[role='menu']");
    if (!menu) return at;
    const labelled = menu.getAttribute("aria-labelledby");
    at = labelled ? (menu.ownerDocument.getElementById(labelled) ?? null) : null;
  }
  return at;
}

/** What has the focus now. An overlay that opens from another overlay keeps that one's origin. */
export function remember(doc: Document = document): Origin {
  const active = doc.activeElement;
  if (!active || active === doc.body || active === doc.documentElement)
    return { element: null, regions: [] };
  const owner = active.closest("[data-return]");
  const inherited = owner ? open.get(owner.getAttribute("data-return") ?? "") : undefined;
  if (inherited) return inherited;
  const element = opener(active);
  if (!element) return { element: null, regions: [] };
  return { element, regions: regionsOf(element, doc) };
}

/** The regions around an element, nearest first. */
export function regionsOf(element: Element, doc: Document = document): Element[] {
  const regions: Element[] = [];
  for (let at = element.parentElement; at && at !== doc.body; at = at.parentElement)
    if (at.matches(regionSelector)) regions.push(at);
  return regions;
}

/** An element that can take the focus now. A roving tab stop (tabindex -1) can. */
const focusable = (el: Element): el is HTMLElement => {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  if (el.closest("[hidden], [inert], [aria-hidden='true']")) return false;
  if (el.hasAttribute("disabled")) return false;
  return !(el instanceof HTMLInputElement && el.type === "hidden");
};
/** A stop to land on when the original element is gone: one that Tab reaches. */
const usable = (el: Element): el is HTMLElement =>
  focusable(el) && el.getAttribute("tabindex") !== "-1";

/** The first stop inside a region that the keyboard can reach. */
function stopIn(region: Element): HTMLElement | null {
  if (usable(region) && region.matches(stopSelector)) return region;
  for (const candidate of region.querySelectorAll(stopSelector))
    if (usable(candidate)) return candidate;
  return null;
}

/** Gives the focus back. Returns whether something now has it. */
export function restore(origin: Origin, doc: Document = document): boolean {
  // Another overlay is open: it owns the focus, and it keeps this origin for when it closes.
  if (doc.querySelector("[data-return]")) return false;
  const preferred = origin.prefer ? doc.querySelector(origin.prefer) : null;
  if (preferred && focusable(preferred)) {
    preferred.focus({ preventScroll: true });
    if (doc.activeElement === preferred) return true;
  }
  const { element, regions } = origin;
  if (element && focusable(element)) {
    element.focus();
    return doc.activeElement === element;
  }
  for (const region of regions) {
    if (!region.isConnected) continue;
    const stop = stopIn(region);
    if (stop) {
      stop.focus();
      return doc.activeElement === stop;
    }
  }
  if (!element && !regions.length) return false;
  const fallback = doc.querySelector(".shell");
  const stop = fallback ? stopIn(fallback) : null;
  stop?.focus();
  return !!stop && doc.activeElement === stop;
}

/**
 * Where the focus goes back to when the overlay was opened from a place that cannot take the keys
 * of the app: `from` is a selector for such places and `to` the selector of where to go instead.
 */
export interface Away {
  from: string;
  to: string;
}

/** The menu bar: a key pressed there belongs to the menu bar, so Delete and F1 do nothing. */
export const leaveMenuBar: Away = { from: "[role='menubar']", to: ".blueprint-canvas" };

/**
 * For the content of a Radix dialog that has no trigger. Radix puts the focus back on a trigger
 * only, so without this an overlay opened by a shortcut leaves the focus on the page body.
 * Spread `content` on Dialog.Content. With `away`, an overlay opened from a place that matches
 * `away.from` (a menu opened with the pointer, say) gives the focus to `away.to` when that exists.
 */
export function useReturnFocus(away?: Away) {
  const id = useId();
  const origin = useRef<Origin | null>(null);
  if (origin.current === null) {
    const where = remember();
    origin.current =
      away && where.element?.closest(away.from) && !where.prefer
        ? { ...where, prefer: away.to }
        : where;
  }
  useLayoutEffect(() => {
    open.set(id, origin.current!);
    return () => {
      open.delete(id);
      // Radix gives the focus back one task later. A person or a test that looks right after the
      // dialog is gone must find it already there, so do it as soon as the unmount is committed
      // and Radix has let go of the focus trap. onCloseAutoFocus does it again, which is harmless.
      queueMicrotask(() => {
        const still = Array.from(document.querySelectorAll("[data-return]")).some(
          (el) => el.getAttribute("data-return") === id,
        );
        if (!still) restore(origin.current!);
      });
    };
  }, [id]);
  return {
    "data-return": id,
    onCloseAutoFocus(event: Event) {
      event.preventDefault();
      restore(origin.current!);
    },
  };
}
