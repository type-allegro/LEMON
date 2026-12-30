// The place a request is answered in (ui/cards/use.ts), for a view that shows one by itself: its
// buttons and its keys count when it has stood still for a moment.
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { CardPlace, useStill } from "../../cards/use.ts";
import type { Look } from "../../kit/look.ts";

/**
 * The button that was pressed goes with what it answered, and the focus goes on to what stands in its
 * place: the `article` in `box`. `is` names what stands there. `byPerson`: it came with a press.
 */
export function useGoesOn(box: RefObject<HTMLElement | null>, is: string, byPerson: boolean): void {
  const was = useRef(byPerson ? null : is);
  useEffect(() => {
    if (was.current === is) return;
    was.current = is;
    const now = document.activeElement;
    if (now === null || now === document.body || now.matches(":disabled"))
      box.current?.querySelector<HTMLElement>("article")?.focus({ preventScroll: true });
  }, [box, is]);
}

const stay = () => {};

export function Placed({
  look,
  request,
  children,
}: {
  look: Look;
  request: string;
  children: ReactNode;
}) {
  const isStill = useStill(request);
  // The view is the one place of its request: all of it, and the keys are for it.
  const place = { look, wide: false, shape: "full", tight: null, isFirst: true } as const;
  return <CardPlace value={{ ...place, isStill, leave: stay }}>{children}</CardPlace>;
}
