import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { remember, restore, regionsOf, type Origin } from "../focus";

/**
 * Focus for a form that takes the place of the button that opened it (docs/ui.md, Inspector).
 * The form takes the focus when it opens. When it closes by its save, Cancel or Escape the focus
 * goes back to that button, or when the button is gone to the nearest control of the same
 * section, never to the page body. A form that goes away because the selection changed was not
 * closed by the user and does not touch the focus.
 */

const fields = "input, select, textarea";
const stops = "button, input, select, textarea, summary, a[href], [tabindex]";

/** A control that the keyboard can reach now. */
function usable(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  if (el.matches(":disabled") || el.getAttribute("tabindex") === "-1") return false;
  if (el.closest("[hidden], [inert], [aria-hidden='true']")) return false;
  return !(el instanceof HTMLInputElement && el.type === "hidden");
}

/** The first field of a form that is not disabled, else its first button. A read-only field cannot take typing. */
export function firstField(form: Element): HTMLElement | null {
  for (const field of form.querySelectorAll(fields))
    if (usable(field) && !(field as HTMLInputElement).readOnly) return field;
  for (const button of form.querySelectorAll("button")) if (usable(button)) return button;
  return null;
}

/** True while the focus is inside the form or lost. A person who moved on keeps the focus where it is. */
export function holding(form: Element | null) {
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) return true;
  return !!form && form.contains(active);
}

/**
 * For the form: it takes the focus at once, and `holds()` says at the moment it closes whether
 * the focus is still its own. Pass that to the owner, which gives the focus back.
 */
export function useFormFocus() {
  const ref = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    if (ref.current) firstField(ref.current)?.focus();
  }, []);
  return { ref, holds: () => holding(ref.current) };
}

/** The first stop that can take the focus in the element, or in the nearest ancestor that has one. */
function nearestStop(from: Element | null): HTMLElement | null {
  for (let at = from; at && at !== document.body; at = at.parentElement)
    for (const stop of at.querySelectorAll(stops)) if (usable(stop)) return stop;
  return null;
}

/** Puts the focus on the first of `targets` that can take it, else on the nearest control of `section`. */
export function giveBack(
  targets: readonly (Element | null | undefined)[],
  section: Element | null,
) {
  for (const target of targets)
    if (target && usable(target)) {
      target.focus();
      if (document.activeElement === target) return;
    }
  nearestStop(section)?.focus();
}

/**
 * For the owner of a button that a form replaces. `arm` is called when the form closes with the
 * targets to try, in order; once the button is back on the page the first one that can take the
 * focus gets it. `section` is the nearest container, searched when no target can.
 */
export function useGiveBack(section: RefObject<Element | null>) {
  const wanted = useRef<(() => (Element | null | undefined)[]) | null>(null);
  useLayoutEffect(() => {
    const targets = wanted.current;
    if (!targets) return;
    wanted.current = null;
    giveBack(targets(), section.current);
  });
  return (targets: () => (Element | null | undefined)[]) => {
    wanted.current = targets;
  };
}

/** The same kind of button again after its owner drew it anew: one button of that name in the first region still on the page. */
function drawnAgain(origin: Origin): HTMLElement | null {
  const old = origin.element;
  if (!old) return null;
  const text = old.textContent?.trim();
  const label = old.getAttribute("aria-label");
  for (const region of origin.regions) {
    if (!region.isConnected) continue;
    const same = Array.from(region.querySelectorAll("button")).filter(
      (b) => b.textContent?.trim() === text && b.getAttribute("aria-label") === label && usable(b),
    );
    return same.length === 1 ? same[0]! : null;
  }
  return null;
}

/**
 * For a form whose owner cannot be changed (the case form of the Tests panel): remembers where
 * the focus was when the form was drawn, and gives it back after the form closed and was removed.
 * `holds()` is read at the moment of closing, as in `useFormFocus`.
 */
export function useReturnToOpener() {
  const { ref, holds } = useFormFocus();
  const origin = useRef<Origin | null>(null);
  if (origin.current === null) origin.current = remember();
  const give = useRef(false);
  useLayoutEffect(() => {
    // The focus was on the page body when the form opened (a click on a button does not focus it in
    // some browsers): the regions around the form stand in for it.
    const at = origin.current!;
    if (!at.element && ref.current)
      origin.current = { element: null, regions: regionsOf(ref.current) };
  }, [ref]);
  useEffect(
    () => () => {
      if (!give.current) return;
      const at = origin.current!;
      const target = at.element?.isConnected ? at.element : drawnAgain(at);
      if (target && usable(target)) target.focus();
      else restore(at);
    },
    [],
  );
  return {
    ref,
    /** Call just before the form closes. */
    closing() {
      give.current = holds();
    },
  };
}

/**
 * For a button that is replaced by a question with Cancel (Remove node). The focus goes to Cancel
 * when the question opens, so that a held Enter cannot confirm a removal, and back to the button
 * when Cancel closes it.
 */
export function useConfirmFocus(asking: boolean) {
  const section = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const giveBack = useGiveBack(section);
  useLayoutEffect(() => {
    if (asking) cancel.current?.focus();
  }, [asking]);
  return {
    section,
    button,
    cancel,
    /** Call just before the question closes without a removal. */
    closing() {
      if (holding(section.current)) giveBack(() => [button.current]);
    },
  };
}
