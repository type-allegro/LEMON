// The rows of the panel at the right: the first five of a long list, with a row for the rest.
import { useState, type ReactNode } from "react";
import { List, ListRow } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { opens } from "./landing.ts";

/** One more than this is shown rather than counted: the row for the rest takes its place too. */
const FIRST = 5;

export interface RowsProps<T> {
  label: string;
  rows: readonly T[];
  id: (row: T) => string | number;
  children: (row: T) => ReactNode;
  /** All are shown, however many: the list has a scroller of its own. */
  whole?: boolean;
}

export function Rows<T>({ label, rows, id, children, whole = false }: RowsProps<T>) {
  const [all, setAll] = useState(false);
  const isLong = !whole && rows.length > FIRST + 1;
  const shown = isLong && !all ? rows.slice(0, FIRST) : rows;
  return (
    <List label={label} className="side-rows">
      {shown.map((row) => (
        <Keyed key={id(row)}>{children(row)}</Keyed>
      ))}
      {isLong && (
        <li>
          <button
            type="button"
            data-row=""
            className="ui-row side-rest"
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all ? t("pro.side.fewer") : t("pro.side.more", { count: rows.length - FIRST })}
          </button>
        </li>
      )}
    </List>
  );
}

const Keyed = ({ children }: { children: ReactNode }) => children;

/** A row that opens something in the place of what is on screen. */
export const Opens = ({ onOpen, children }: { onOpen: () => void; children: ReactNode }) => (
  <ListRow onOpen={opens(onOpen)}>{children}</ListRow>
);

/** A row that only says something. */
export const Says = ({ children }: { children: ReactNode }) => (
  <li className="side-says">{children}</li>
);

/** What stands at the end of a row. */
export const End = ({ children }: { children: ReactNode }) => (
  <span className="side-end">{children}</span>
);
