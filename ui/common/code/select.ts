// Lines that are copied (docs/desktop.md section 12.7): the text without numbers and signs, also of
// lines that are not drawn any more because the person scrolled on while selecting. With the keyboard
// Shift and an arrow select whole lines (section 15.4).
import { useEffect, useRef, type PointerEvent, type RefObject } from "react";
import { announce } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { indexOf, nameOf, rowOf, type Layout, type RowName } from "./layout.ts";
import type { LaidRow } from "./rows.ts";

/** A place in the text: a row, and how many of its letters stand before. */
export interface Point extends RowName {
  offset: number;
}
type Side = "before" | "after";

/** The text of a row, null when it has none on the side that is copied. */
function textOf(row: LaidRow | null, side: Side): string | null {
  if (row?.kind === "line") return row.line.text;
  return row?.kind === "pair" ? (row[side]?.line.text ?? null) : null;
}

/** The text between two points, in either order; null when one of them is gone. */
export function textBetween(layout: Layout, a: Point, b: Point, side: Side): string | null {
  const [from, to] = [
    { ...a, index: indexOf(layout, a) },
    { ...b, index: indexOf(layout, b) },
  ].sort((x, y) => x.index - y.index || x.offset - y.offset);
  if (!from || !to || from.index < 0) return null;
  const lines: string[] = [];
  for (let index = from.index; index <= to.index; index++) {
    const text = textOf(rowOf(layout, index).row, side);
    if (text === null) continue;
    const start = index === from.index ? from.offset : 0;
    lines.push(text.slice(start, index === to.index ? to.offset : undefined));
  }
  return lines.join("\n");
}

const TEXT = ".ui-diff-line > span:last-child";

/** Where in the rows a place of the page is; null for one that is in none of them. */
function pointAt(layout: Layout, node: Node | null, offset: number): Point | null {
  const element = node instanceof Element ? node : node?.parentElement;
  const row = element?.closest(".ui-virtual-row");
  if (!node || !row) return null;
  const name = nameOf(layout, Number(row.ariaPosInSet) - 1);
  const text = element?.closest(TEXT);
  if (!text) return { ...name, offset: 0 };
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(node, offset);
  return { ...name, offset: range.toString().length };
}

/** The text of a drawn row, on the side that is copied when there are two. */
const lineIn = (row: Element, side: Side): Element | null =>
  row.querySelector(`.code-half[data-side="${side}"] ${TEXT}`) ??
  (row.querySelector(".code-half") ? null : row.querySelector(TEXT));

/** For the frame of a view of code. */
export function useCopied(frame: RefObject<HTMLElement | null>, layout: Layout) {
  const now = useRef(layout);
  useEffect(() => {
    now.current = layout;
  });
  useEffect(() => {
    let [from, to]: [Point | null, Point | null] = [null, null];
    // Where it begins is taken once. When that row is not drawn any more, the browser lets the
    // selection begin at the next row that is.
    let isNew = true;
    const begin = () => (isNew = true);
    const isOurs = (node: Node | null) => node !== null && frame.current?.contains(node) === true;
    const look = () => {
      const chosen = getSelection();
      if (!chosen || !isOurs(chosen.focusNode) || !isOurs(chosen.anchorNode)) {
        [from, to] = [null, null];
        return;
      }
      if (isNew) from = pointAt(now.current, chosen.anchorNode, chosen.anchorOffset);
      isNew = from === null;
      to = pointAt(now.current, chosen.focusNode, chosen.focusOffset) ?? to;
    };
    const sideNow = (): Side => (frame.current?.dataset.side === "before" ? "before" : "after");
    /** Shift and an arrow select the first line on screen, then one line more or less. */
    const key = (event: KeyboardEvent) => {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      const list = frame.current?.querySelector<HTMLElement>(".ui-virtual");
      const chosen = getSelection();
      if (step === 0 || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      if (!list || !chosen || event.target !== list) return;
      event.preventDefault();
      const rows = [...list.querySelectorAll<HTMLElement>(".ui-virtual-row")].flatMap((row) => {
        const text = lineIn(row, sideNow());
        return text ? [{ row, text, index: Number(row.ariaPosInSet) - 1 }] : [];
      });
      const at = from && to && !chosen.isCollapsed ? indexOf(now.current, to) : -1;
      const next =
        at < 0
          ? rows.find(({ row }) => row.offsetTop >= list.scrollTop)
          : step > 0
            ? rows.find(({ index }) => index > at)
            : rows.findLast(({ index }) => index < at);
      if (!next) return;
      const { row, text, index } = next;
      const begun = at < 0 ? index : indexOf(now.current, from!);
      const isUp = index < begun;
      // Of a first line that is not drawn any more the selection shows what is.
      const first = (
        rows.find((one) => one.index === begun) ??
        (isUp ? rows.at(-1) : rows[0]) ??
        next
      ).text;
      // The whole of the first line stays in it, also when the way goes up from there.
      const whole = textOf(rowOf(now.current, begun).row, sideNow()) ?? "";
      from = { ...nameOf(now.current, begun), offset: isUp ? whole.length : 0 };
      isNew = false;
      const [start, end] = isUp ? [first.childNodes.length, 0] : [0, text.childNodes.length];
      chosen.setBaseAndExtent(first, start, text, end);
      const below = row.offsetTop + row.offsetHeight - list.clientHeight;
      if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
      else if (below > list.scrollTop) list.scrollTop = below;
      to = { ...nameOf(now.current, index), offset: isUp ? 0 : text.textContent.length };
      const lines = textBetween(now.current, from, to, sideNow())?.split("\n") ?? [];
      announce(t("code.chosen", { count: lines.length }), "code");
    };
    const copy = (event: ClipboardEvent) => {
      if (!from || !to || getSelection()?.isCollapsed !== false) return;
      const text = textBetween(now.current, from, to, sideNow());
      if (!text || !event.clipboardData) return;
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
    };
    document.addEventListener("selectstart", begin);
    document.addEventListener("selectionchange", look);
    document.addEventListener("copy", copy);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("selectstart", begin);
      document.removeEventListener("selectionchange", look);
      document.removeEventListener("copy", copy);
      document.removeEventListener("keydown", key);
    };
  }, [frame]);
  return {
    // Side by side only the side where the person begins is selected (code.css).
    onPointerDown: ({ target }: PointerEvent) => {
      const side = (target as Element).closest<HTMLElement>("[data-side]:not(.code-view)");
      if (side && frame.current) frame.current.dataset.side = side.dataset.side;
    },
  };
}
