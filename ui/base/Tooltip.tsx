// The words at the pointer. One layer serves the whole window: an element only says its text with
// `tip`, so a row of a long list costs nothing. The layer comes with the pointer after a moment and
// at once with the focus that the keys moved, Escape hides it, and it never takes a press.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { isByKeys } from "../state/focus.ts";
import { shownKeys } from "../state/keys.ts";
import "./Tooltip.css";

const AFTER_MS = 450;
const GAP = 6;

/** What the pointer says over an element. Give its keys when it has some. */
export const tip = (text: string, keys?: string) => ({ "data-tip": text, "data-tip-keys": keys });

/** A text in one line. When it does not fit, the pointer or the focus shows the whole of it. */
export const Cut = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={className ? `ui-cut ${className}` : "ui-cut"} data-tip-cut="">
    {children}
  </span>
);

interface Shown {
  of: HTMLElement;
  /** What the words stand clear of: `of`, or the element around it that has the focus and its ring. */
  beside: Element;
  text: string;
  keys: string | null;
}

/** Lists that have the focus themselves while the keys go from row to row. */
const LISTS = '[role="listbox"], [role="tree"], [role="grid"], [role="combobox"]';
const MOVES = /^(Arrow(Up|Down)|Page(Up|Down)|Home|End)$/;
/** The row of a list the keys are on. */
const rowOf = (list: Element) =>
  document.getElementById(list.getAttribute("aria-activedescendant") ?? "");

/** At the end of its line, or below the last line it has room for. */
const isCut = (element: HTMLElement) =>
  element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight + 1;

function tipOf(target: EventTarget | null, focus: boolean): Shown | null {
  if (!(target instanceof Element)) return null;
  const own = target.closest<HTMLElement>("[data-tip], [data-tip-cut]");
  // The focus is on the row, the text that was cut is inside it. A region has many.
  const inside =
    focus && !target.matches("[data-region]")
      ? [...target.querySelectorAll<HTMLElement>("[data-tip-cut]")].find(isCut)
      : undefined;
  const of = own ?? inside;
  if (!of) return null;
  const beside = own ? of : target;
  if (of.dataset.tip === undefined) {
    // The text may stand beside an icon, which is all that is left of it when there is no room.
    const cut = [of, ...of.querySelectorAll<HTMLElement>("[data-tip-cut]")].find(isCut);
    return cut ? { of, beside, text: cut.textContent, keys: null } : null;
  }
  return { of, beside, text: of.dataset.tip, keys: of.dataset.tipKeys ?? null };
}

export function Tooltips() {
  const [shown, setShown] = useState<Shown | null>(null);
  const layer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over: Element | null = null;
    let byKeys = false;
    const hide = () => {
      clearTimeout(timer);
      over = null;
      byKeys = false;
      setShown(null);
    };
    const enter = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const next = tipOf(event.target, false);
      if (next && next.of === over) return;
      hide();
      if (!next) return;
      over = next.of;
      timer = setTimeout(() => setShown(tipOf(next.of, false)), AFTER_MS);
    };
    const focus = (event: FocusEvent) => {
      const { target } = event;
      // After a press the focus only comes back, such as from a menu or to the window.
      if (isByKeys() && target instanceof Element && target.matches(":focus-visible")) {
        clearTimeout(timer);
        const field = target.matches("input, textarea");
        const of = target.matches(LISTS) && !field ? rowOf(target) : target;
        setShown(tipOf(of, true));
      }
    };
    const key = ({ key: pressed, target }: KeyboardEvent) => {
      if (pressed === "Escape") hide();
      if (!MOVES.test(pressed) || !(target instanceof Element) || !target.matches(LISTS)) return;
      // The whole text of a row comes when the keys rest on it, also when the list has scrolled.
      hide();
      byKeys = true;
      timer = setTimeout(() => setShown(tipOf(rowOf(target), true)), AFTER_MS);
    };
    const scroll = () => (byKeys ? setShown(null) : hide());
    const on = { passive: true, capture: true } as const;
    document.addEventListener("pointerover", enter, on);
    document.addEventListener("pointerdown", hide, on);
    document.addEventListener("focusin", focus, on);
    document.addEventListener("focusout", hide, on);
    document.addEventListener("scroll", scroll, on);
    document.addEventListener("keydown", key, on);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", enter, on);
      document.removeEventListener("pointerdown", hide, on);
      document.removeEventListener("focusin", focus, on);
      document.removeEventListener("focusout", hide, on);
      document.removeEventListener("scroll", scroll, on);
      document.removeEventListener("keydown", key, on);
    };
  }, []);

  useLayoutEffect(() => {
    const box = layer.current;
    if (!box || !shown) return;
    const of = shown.of.getBoundingClientRect();
    const beside = shown.beside.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = box;
    const x = Math.max(GAP, Math.min(of.left + (of.width - width) / 2, innerWidth - width - GAP));
    const below = beside.bottom + GAP;
    const y = below + height > innerHeight ? Math.max(GAP, beside.top - GAP - height) : below;
    box.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
  }, [shown]);

  if (!shown?.of.isConnected) return null;
  return createPortal(
    // Its text is the name of the element or the text inside it: a screen reader has read it.
    <div ref={layer} className="ui-tooltip" aria-hidden="true">
      {shown.text}
      {shown.keys && <kbd>{shownKeys(shown.keys)}</kbd>}
    </div>,
    document.body,
  );
}
