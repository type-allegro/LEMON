// The bar of the zoom (SPEC.md 8.2): how much time the board shows, from 15 minutes to 6 hours. It
// stands in the bar with the buttons, and in the wide timeline with `Show all`.
import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { KitButton } from "../../kit/KitButton.tsx";
import { KitIcon } from "../../kit/KitIcon.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { handleOf, SPAN, spanOf } from "../scale.ts";
import { useTimeline } from "../state.ts";
import { LARGER, SMALLER, whole, zoomed } from "./seen.ts";
import { useKnown, type Known } from "./times.ts";
import { spanWord } from "./words.ts";
import "./board.css";

/** What a key of the slider does. */
const KEYS: Record<string, number> = {
  ArrowRight: 0.9,
  ArrowUp: 0.9,
  ArrowLeft: 1.11,
  ArrowDown: 1.11,
};

export function Zoom() {
  return <Bar known={useKnown()} />;
}

function Bar({ known }: { known: Known | null }) {
  const span = useTimeline((chosen) => chosen.span);
  const wide = useTimeline((chosen) => chosen.wide);
  const held = useRef(false);
  useLanguage();

  const set = (next: number) => {
    const { span, from, at, set } = useTimeline.getState();
    if (known) set(zoomed(known, span, from, next, at ?? known.now));
  };
  const go = (event: PointerEvent<HTMLElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    set(spanOf(Math.min(100, Math.max(0, ((event.clientX - left) / width) * 100))));
  };
  const press = (event: KeyboardEvent) => {
    const { key } = event;
    const part = KEYS[key];
    if (part !== undefined) set(span * part);
    else if (key === "Home") set(SPAN.most);
    else if (key === "End") set(SPAN.least);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <span className={wide ? "tl-zoom tl-zoom-wide" : "tl-zoom"}>
      <button
        type="button"
        className="tl-zoom-button"
        aria-label={t("board.smaller")}
        onClick={() => set(span * SMALLER)}
      >
        <KitIcon name="minus" size={16} />
      </button>
      <span
        className="tl-zoom-track"
        role="slider"
        tabIndex={0}
        aria-label={t("board.span")}
        aria-valuemin={SPAN.least}
        aria-valuemax={SPAN.most}
        aria-valuenow={Math.round(span)}
        aria-valuetext={spanWord(span)}
        onKeyDown={press}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          held.current = true;
          go(event);
        }}
        onPointerMove={(event) => held.current && go(event)}
        onPointerUp={() => (held.current = false)}
        onPointerCancel={() => (held.current = false)}
      >
        <i style={{ left: `${handleOf(span)}%` }} />
      </span>
      <button
        type="button"
        className="tl-zoom-button"
        aria-label={t("board.larger")}
        onClick={() => set(span * LARGER)}
      >
        <KitIcon name="plus" size={16} />
      </button>
      <b>{spanWord(span)}</b>
      {wide && (
        <KitButton small onClick={() => known && useTimeline.getState().set(whole(known))}>
          {t("board.all")}
        </KitButton>
      )}
    </span>
  );
}
