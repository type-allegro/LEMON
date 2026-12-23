import type { KeyboardEvent } from "react";

/**
 * Keys of a segmented control that is a radio group (role="radiogroup" with role="radio"
 * buttons): the checked button is the one tab stop (`tabIndex={checked ? 0 : -1}`), and the arrow
 * keys, Home and End move to the next enabled button and choose it, as native radio buttons do.
 */
export function radioGroupKeyDown(event: KeyboardEvent<HTMLElement>): void {
  const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
  const backward = event.key === "ArrowLeft" || event.key === "ArrowUp";
  const first = event.key === "Home";
  const last = event.key === "End";
  if (!forward && !backward && !first && !last) return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const radios = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
  ];
  if (radios.length === 0) return;
  const at = radios.indexOf(document.activeElement as HTMLButtonElement);
  let next = 0;
  if (forward) next = (at + 1) % radios.length;
  else if (backward) next = (at <= 0 ? radios.length : at) - 1;
  else if (last) next = radios.length - 1;
  event.preventDefault();
  const target = radios[next]!;
  target.focus();
  if (target.getAttribute("aria-checked") !== "true") target.click();
}

/** The one tab stop of a radio group: the checked button, or the first when none is checked. */
export function radioTabIndex(checked: boolean, anyChecked: boolean, first: boolean): 0 | -1 {
  return checked || (!anyChecked && first) ? 0 : -1;
}
