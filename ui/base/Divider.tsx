import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { t } from "../l10n/index.ts";
import { names } from "./names.ts";
import "./Divider.css";

/** One press of an arrow key moves the edge this far, with Shift four times as far. */
const STEP = 16;

export interface DividerProps {
  /** The panel it resizes. */
  label: string;
  /** The side of the panel it stands on. */
  side: "left" | "right" | "top" | "bottom";
  size: number;
  least: number;
  most: number;
  /** The size a double click gives back. */
  first: number;
  onResize: (size: number) => void;
}

/**
 * The edge of a panel. It takes no room: it lies over the line between two panes. Put it into the
 * panel, which has to be `position: relative`.
 */
export function Divider({ label, side, size, least, most, first, onResize }: DividerProps) {
  const from = useRef<{ at: number; size: number } | null>(null);
  const upright = side === "left" || side === "right";
  /** Towards which the panel grows: right and down, or left and up. */
  const sign = side === "right" || side === "bottom" ? 1 : -1;
  const set = (next: number) => {
    const inside = Math.round(Math.max(least, Math.min(most, next)));
    if (inside !== size) onResize(inside);
  };
  /** A small window gives the panel less than it wants. The next press goes on from what is seen. */
  const seen = (event: { currentTarget: Element }) => {
    const panel = event.currentTarget.parentElement!;
    return Math.min(size, upright ? panel.offsetWidth : panel.offsetHeight);
  };
  const place = (event: PointerEvent) => (upright ? event.clientX : event.clientY);

  const keys = (event: KeyboardEvent) => {
    const more = upright ? "ArrowRight" : "ArrowDown";
    const less = upright ? "ArrowLeft" : "ArrowUp";
    const by = STEP * (event.shiftKey ? 4 : 1) * (event.key === less ? -sign : sign);
    if (event.key === more || event.key === less) set((by < 0 ? seen(event) : size) + by);
    else if (event.key === "Home") set(least);
    else if (event.key === "End") set(most);
    // As a double click.
    else if (event.key === "Enter") set(first);
    else return;
    event.preventDefault();
  };

  return (
    <div
      className={names("ui-divider", `ui-divider-${side}`)}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={upright ? "vertical" : "horizontal"}
      aria-valuenow={size}
      aria-valuetext={t("parts.size", { size })}
      aria-valuemin={least}
      aria-valuemax={most}
      onKeyDown={keys}
      onDoubleClick={() => set(first)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        from.current = { at: place(event), size: seen(event) };
      }}
      onPointerMove={(event) => {
        if (from.current) set(from.current.size + sign * (place(event) - from.current.at));
      }}
      onPointerUp={() => (from.current = null)}
      onPointerCancel={() => (from.current = null)}
    />
  );
}
