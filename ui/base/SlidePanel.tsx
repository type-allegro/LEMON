import { useEffect, useRef, useState, type ReactNode } from "react";
import { names } from "./names.ts";
import "./SlidePanel.css";

export interface SlidePanelProps {
  open: boolean;
  label: string;
  children: ReactNode;
  className?: string;
}

/**
 * A panel that comes in from the right edge of its place and leaves there. What was in it stays
 * drawn until it is out, and cannot be reached meanwhile. `--time-slide` is the time it takes, for
 * what makes room beside it.
 */
export function SlidePanel({ open, label, children, className }: SlidePanelProps) {
  const panel = useRef<HTMLElement>(null);
  const [there, setThere] = useState(open);
  const [last, setLast] = useState(children);
  // A panel that was open when its screen came stands there. Only one that is opened slides in.
  const [comes, setComes] = useState(!open);
  if (!open && !comes) setComes(true);
  if (open && !there) setThere(true);
  if (open && last !== children) setLast(children);

  useEffect(() => {
    const { current } = panel;
    if (open || !there || !current) return;
    // Without a movement (reduced motion) nothing would say that it has ended.
    const gone = Promise.allSettled(current.getAnimations().map((animation) => animation.finished));
    let still = true;
    void gone.then(() => still && setThere(false));
    return () => {
      still = false;
    };
  }, [open, there]);

  if (!there) return null;
  return (
    <aside
      ref={panel}
      data-region=""
      tabIndex={-1}
      aria-label={label}
      inert={!open}
      className={names("ui-slide", open && "ui-slide-open", comes && "ui-slide-comes", className)}
    >
      {open ? children : last}
    </aside>
  );
}
