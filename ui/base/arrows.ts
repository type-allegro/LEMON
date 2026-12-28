// The arrow keys inside a list (docs/desktop.md section 15.4): Tab enters the list at one row and
// leaves it again, the arrows go from row to row.
import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";

const ROW = "[data-row]";

/** The row that is `step` away, or the first or last one. */
function rowTo(rows: HTMLElement[], key: string, across: boolean): HTMLElement | undefined {
  const at = rows.indexOf(document.activeElement as HTMLElement);
  if (key === "Home") return rows[0];
  if (key === "End") return rows.at(-1);
  if (key === (across ? "ArrowRight" : "ArrowDown")) return rows[at + 1];
  if (key === (across ? "ArrowLeft" : "ArrowUp")) return rows[Math.max(0, at - 1)];
  return undefined;
}

/**
 * For the element around rows that have `data-row`. Exactly one row can be reached with Tab: the
 * one that had the focus last, else the chosen one, else the first.
 */
export function useArrows<E extends HTMLElement>(across = false) {
  const list: RefObject<E | null> = useRef<E>(null);
  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>(ROW) ?? [])];
  const reach = (row: HTMLElement | undefined) => {
    for (const one of rows()) one.tabIndex = one === row ? 0 : -1;
  };

  // The rows change with every drawing, so there is no list of things to compare here.
  useLayoutEffect(() => {
    const all = rows();
    const reached = all.filter((row) => row.tabIndex === 0);
    if (reached.length === 1) return;
    reach(all.find((row) => row.ariaSelected === "true" || row.ariaCurrent) ?? all[0]);
  });

  return {
    ref: list,
    onFocus: (event: { target: EventTarget }) => {
      const { target } = event;
      if (target instanceof HTMLElement && target.matches(ROW)) reach(target);
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches(ROW)) return;
      const next = rowTo(rows(), event.key, across);
      if (!next) return;
      event.preventDefault();
      next.focus();
    },
  };
}
