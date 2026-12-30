// What stands over the canvas closes on a press outside (SPEC.md 7.3).
import { useEffect, useRef } from "react";

/** A press that moved this far was a pull at the board. */
const PULLED = 4;
/** What opened from inside it, and takes the press for itself. */
const LAYER = ".ui-menu, .ui-dialog";

/** `isInside` says of what was pressed whether it belongs to the open part. Null while none is open. */
export function useOutside(isInside: ((target: Element) => boolean) | null, close: () => void) {
  const now = useRef({ isInside, close });
  useEffect(() => {
    now.current = { isInside, close };
  });
  const isOpen = isInside !== null;
  useEffect(() => {
    if (!isOpen) return;
    // What began inside is no press outside: a menu that opens takes the pointer from what is below
    // it, and a text that is chosen can end anywhere.
    let from = { x: 0, y: 0, isOwn: false };
    const down = ({ target, clientX, clientY }: PointerEvent) => {
      const isOwn =
        document.querySelector(LAYER) !== null ||
        (target instanceof Element && now.current.isInside?.(target) === true);
      from = { x: clientX, y: clientY, isOwn };
    };
    const click = ({ target, clientX, clientY, detail }: MouseEvent) => {
      if (!(target instanceof Element) || !target.isConnected) return;
      if (target.closest(LAYER) || now.current.isInside?.(target)) return;
      // A button that is pressed with a key has no place, and nobody pulled at the board with it.
      if (detail > 0 && (from.isOwn || Math.hypot(clientX - from.x, clientY - from.y) > PULLED))
        return;
      now.current.close();
    };
    window.addEventListener("pointerdown", down, { capture: true });
    window.addEventListener("click", click, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", down, { capture: true });
      window.removeEventListener("click", click, { capture: true });
    };
  }, [isOpen]);
}
