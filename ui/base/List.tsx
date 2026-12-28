import type { ReactNode } from "react";
import { useArrows } from "./arrows.ts";
import { names } from "./names.ts";
import "./List.css";

/** Rows the person can open or choose, with the arrow keys. */
export function List({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const arrows = useArrows<HTMLUListElement>();
  return (
    <ul {...arrows} className={names("ui-list", className)} aria-label={label}>
      {children}
    </ul>
  );
}

export interface ListRowProps {
  /** It is the one that is shown elsewhere. */
  on?: boolean;
  onOpen: () => void;
  /** For a row whose contents do not say enough. */
  label?: string;
  children: ReactNode;
  className?: string;
}

/** A row. Enter, the space bar and a click open it. Nothing inside it can be pressed by itself. */
export const ListRow = ({ on = false, onOpen, label, children, className }: ListRowProps) => (
  <li>
    <button
      type="button"
      data-row=""
      className={names("ui-row", className)}
      aria-current={on || undefined}
      aria-label={label}
      onClick={onOpen}
    >
      {children}
    </button>
  </li>
);
