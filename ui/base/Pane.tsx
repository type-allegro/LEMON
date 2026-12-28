// The plain blocks the panes of both modes are built from.
import type { ReactNode } from "react";
import { t } from "../l10n/index.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { names } from "./names.ts";
import { Cut } from "./Tooltip.tsx";
import "./Pane.css";

/** A part of the window that F6 goes to. It keeps the last focus inside it (ui/state/keys.ts). */
export const Region = ({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) => (
  <section
    data-region=""
    tabIndex={-1}
    aria-label={label}
    className={names("ui-region", className)}
  >
    {children}
  </section>
);

/** The head of a pane: its name, a small word behind it, its buttons at the end. */
export const PaneHead = ({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children?: ReactNode;
}) => (
  <header className="ui-pane-head">
    <h2>{title}</h2>
    {note !== undefined && <small>{note}</small>}
    <span className="ui-space" />
    {children}
  </header>
);

/** The row of tools above what they change. */
export const ToolRow = ({ children, label }: { children: ReactNode; label: string }) => (
  <div className="ui-tools" role="toolbar" aria-label={label}>
    {children}
  </div>
);

export const Rule = () => <span className="ui-rule" aria-hidden="true" />;

/** A number in a small box. Yellow with its meaning for a screen reader when it counts what waits. */
export const Count = ({ children, waiting = false }: { children: number; waiting?: boolean }) => (
  <em className={names("ui-count", waiting && "ui-count-waiting")}>
    <span aria-hidden={waiting || undefined}>{children}</span>
    {waiting && <span className="ui-unseen">{t("parts.waiting", { count: children })}</span>}
  </em>
);

/** Lines added and removed. */
export function Counts({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null;
  return (
    <span className="ui-counts" role="img" aria-label={t("parts.counts", { added, removed })}>
      {added > 0 && <span className="ui-counts-added">+{added}</span>}
      {added > 0 && removed > 0 && " "}
      {removed > 0 && <span className="ui-counts-removed">−{removed}</span>}
    </span>
  );
}

/** A short name in mono, such as a function on a line of the map, or a filter that can be taken off. */
export const Chip = ({
  children,
  onRemove,
  removeLabel,
}: {
  children: string;
  onRemove?: () => void;
  /** What the button that takes it off says. */
  removeLabel?: string;
}) => (
  <span className="ui-chip">
    <Cut>{children}</Cut>
    {onRemove && (
      <button type="button" aria-label={removeLabel} onClick={onRemove}>
        <Icon name="x" size={11} weight={2} />
      </button>
    )}
  </span>
);

/** What is known about a thing, name by name. */
export const Facts = ({
  rows,
}: {
  rows: readonly { name: string; value: ReactNode; id?: string }[];
}) => (
  <dl className="ui-facts">
    {rows.map(({ name, value, id = name }) => (
      <div key={id}>
        <dt>{name}</dt>
        <dd>{value}</dd>
      </div>
    ))}
  </dl>
);

/** The thing a pane is about: its name, what it is, what can be done with it. */
export const Subject = ({
  title,
  start,
  end,
  note,
  brief,
  children,
}: {
  title: ReactNode;
  /** The mark or icon before the name. */
  start?: ReactNode;
  /** The numbers behind it. */
  end?: ReactNode;
  note?: ReactNode;
  /** The pane says the whole name again below, so that two lines of it are enough here. */
  brief?: boolean;
  /** Its buttons. */
  children?: ReactNode;
}) => (
  <div className="ui-subject" data-brief={brief || undefined}>
    <h1>
      {start}
      <span>{title}</span>
      {end}
    </h1>
    {note && <p>{note}</p>}
    {children && <div className="ui-buttons">{children}</div>}
  </div>
);

/** A block with a small heading. */
export const Section = ({
  title,
  end,
  children,
}: {
  title: string;
  end?: ReactNode;
  children: ReactNode;
}) => (
  <section className="ui-section">
    <h2>
      {title}
      {end !== undefined && <em>{end}</em>}
    </h2>
    {children}
  </section>
);

export interface Line {
  id: string;
  /** The mark or icon before it. */
  start?: ReactNode;
  text: ReactNode;
  /** A number, a time or a word at the end. */
  end?: ReactNode;
}

/** The rows of a section, each with something at its end. */
export const Lines = ({ rows }: { rows: readonly Line[] }) => (
  <ul className="ui-lines">
    {rows.map(({ id, start, text, end }) => (
      <li key={id}>
        {start}
        <span>{text}</span>
        {end !== undefined && <span className="ui-lines-end">{end}</span>}
      </li>
    ))}
  </ul>
);

export interface CheckRow {
  id: string;
  text: ReactNode;
  /** `null` while it is not known. */
  ok: boolean | null;
  /** What the picture before it says, for a screen reader. */
  state: string;
  end?: ReactNode;
}

/** Things that were checked, each with how it went. */
export const Checks = ({ rows }: { rows: readonly CheckRow[] }) => (
  <ul className="ui-checks">
    {rows.map(({ id, text, ok, state, end }) => (
      <li key={id} data-ok={ok ?? undefined}>
        <Icon
          name={ok === null ? "radio" : ok ? "check" : "x"}
          size={14}
          weight={ok === null ? 1.75 : 2.2}
        />
        <span className="ui-unseen">{state}</span>
        <span>{text}</span>
        {end !== undefined && <span className="ui-checks-end">{end}</span>}
      </li>
    ))}
  </ul>
);

/** One line that says there is nothing, or that all is well. */
export const None = ({ children, icon }: { children: ReactNode; icon?: IconName }) => (
  <p className="ui-none">
    {icon && <Icon name={icon} size={13} weight={2.2} />}
    {children}
  </p>
);

/** A line that opens what is below it, such as `Finished today 3`. */
export function Fold({
  title,
  end,
  open,
  onOpen,
  children,
}: {
  title: string;
  end?: ReactNode;
  open: boolean;
  onOpen: (open: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <div className="ui-fold">
      <button type="button" aria-expanded={open} onClick={() => onOpen(!open)}>
        <Icon name={open ? "down" : "right"} size={12} weight={2} />
        {title}
        {end !== undefined && <em>{end}</em>}
      </button>
      {open && children}
    </div>
  );
}

export interface Column<R> {
  id: string;
  /** Its heading; empty for a column that explains itself. */
  title: string;
  cell: (row: R) => ReactNode;
  width?: number;
  end?: boolean;
}

export function Table<R>({
  label,
  columns,
  rows,
  rowKey,
  chosen,
}: {
  label: string;
  columns: readonly Column<R>[];
  rows: readonly R[];
  rowKey: (row: R) => string;
  chosen?: string | null;
}) {
  return (
    <table className="ui-table" aria-label={label}>
      <thead>
        <tr>
          {columns.map(({ id, title, width, end }) => (
            <th key={id} scope="col" style={{ width }} data-end={end || undefined}>
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)} aria-current={rowKey(row) === chosen || undefined}>
            {columns.map(({ id, cell, end }) => (
              <td key={id} data-end={end || undefined}>
                {cell(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
