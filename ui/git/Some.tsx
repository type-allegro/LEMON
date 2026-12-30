// A list that can be long, in a room of its own: the first of it, the rest with a press, and how many
// the host left out.
import { useState, type ReactNode } from "react";
import { KitButton } from "../kit/index.ts";
import { t } from "../l10n/index.ts";

/** Rows drawn at first. */
const ROWS = 100;

export interface SomeProps<T> {
  /** What the list is of, for a screen reader. */
  label: string;
  all: readonly T[];
  /** Says how many there are besides `all`. */
  more?: ReactNode;
  children: (one: T) => ReactNode;
}

export function Some<T>({ label, all, more, children }: SomeProps<T>) {
  const [isWhole, setWhole] = useState(false);
  const shown = isWhole ? all : all.slice(0, ROWS);
  return (
    <div className="git-rows">
      <ul aria-label={label}>{shown.map(children)}</ul>
      {shown.length < all.length && (
        <KitButton small onClick={() => setWhole(true)}>
          {t("git.branches.show", { count: all.length - shown.length })}
        </KitButton>
      )}
      {shown.length === all.length && more && <p>{more}</p>}
    </div>
  );
}
