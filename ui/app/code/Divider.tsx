import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { useApp, useAppStore } from "../context";
import { splitWidthRange } from "../store";

/** The draggable, keyboard-operable divider between the canvas and the code view. */
export function Divider() {
  const store = useAppStore();
  const width = useApp((s) => s.layout.splitWidth);
  const origin = useRef<{ x: number; width: number } | null>(null);

  function down(e: PointerEvent<HTMLDivElement>) {
    origin.current = { x: e.clientX, width };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    // The code view is on the right, so dragging to the left makes it wider.
    if (origin.current)
      store.getState().setSplitWidth(origin.current.width - (e.clientX - origin.current.x));
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.shiftKey ? 40 : 10;
    if (e.key === "ArrowLeft") store.getState().setSplitWidth(width + step);
    else if (e.key === "ArrowRight") store.getState().setSplitWidth(width - step);
    else return;
    e.preventDefault();
  }
  return (
    <div
      className="divider"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize code view"
      aria-valuemin={splitWidthRange.min}
      aria-valuemax={splitWidthRange.max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={() => (origin.current = null)}
      onPointerCancel={() => (origin.current = null)}
      onKeyDown={key}
    />
  );
}
