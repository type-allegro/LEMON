// A menu under a button and a menu at the pointer. Both take the same rows, so what the pointer
// offers can also stand under a button for the keyboard. Radix has the keys: arrows, Home, End, the
// first letters of a row, Escape, and the focus goes back where it was.
import * as Context from "@radix-ui/react-context-menu";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { useRef, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import type { Tool } from "../../shared/journal.ts";
import { giveBack } from "../state/focus.ts";
import { shownKeys, spokenKeys } from "../state/keys.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { AgentMark } from "./Logo.tsx";
import { Count } from "./Pane.tsx";
import { Cut } from "./Tooltip.tsx";
import "./Menu.css";

interface Row {
  id: string;
  text: string;
  icon?: IconName;
  /** The mark of an agent in the place of an icon. */
  agent?: Tool;
  /** A command or a path: its letters are those of a program. */
  code?: boolean;
  /** What stands quietly behind the text, which is bold then. */
  note?: string;
  off?: boolean;
}

export type MenuRow =
  | (Row & {
      kind?: "action";
      onChoose: () => void;
      keys?: string;
      /** How many requests wait there. */
      waiting?: number;
      /** What stands at the end of the row, such as the marks of agents. */
      end?: ReactNode;
      /** One of several: it has a check when it is the chosen one. */
      chosen?: boolean;
      danger?: boolean;
    })
  | (Row & { kind: "more"; rows: readonly MenuRow[] })
  | { kind: "line"; id: string };

/** The parts of Radix both menus have. */
type Parts = Pick<
  typeof Dropdown,
  "Portal" | "Item" | "CheckboxItem" | "Separator" | "Sub" | "SubTrigger" | "SubContent"
>;

const Start = ({ row }: { row: Row & { chosen?: boolean } }) =>
  row.agent ? (
    <AgentMark agent={row.agent} named />
  ) : row.chosen ? (
    <Icon name="check" />
  ) : row.icon ? (
    <Icon name={row.icon} />
  ) : null;

function Rows({ parts: P, rows }: { parts: Parts; rows: readonly MenuRow[] }) {
  return rows.map((row) => {
    if (row.kind === "line") return <P.Separator key={row.id} className="ui-menu-line" />;
    if (row.kind === "more")
      return (
        <P.Sub key={row.id}>
          <P.SubTrigger className="ui-menu-row" disabled={row.off}>
            <Start row={row} />
            <Cut>{row.text}</Cut>
            <Icon name="right" size={13} className="ui-menu-end" />
          </P.SubTrigger>
          <P.Portal>
            <P.SubContent className="ui-menu" collisionPadding={6} sideOffset={2}>
              <Rows parts={P} rows={row.rows} />
            </P.SubContent>
          </P.Portal>
        </P.Sub>
      );
    const inside = (
      <>
        <Start row={row} />
        <Cut className={row.code ? "ui-menu-code" : undefined}>{row.text}</Cut>
        {row.note && (
          <small className="ui-menu-behind">
            <Cut>{row.note}</Cut>
          </small>
        )}
        {row.waiting ? <Count waiting>{row.waiting}</Count> : null}
        {row.end && <span className="ui-menu-end">{row.end}</span>}
        {row.keys && (
          <kbd className="ui-menu-end" aria-hidden="true">
            {shownKeys(row.keys)}
          </kbd>
        )}
      </>
    );
    const common = {
      className: row.danger ? "ui-menu-row ui-menu-danger" : "ui-menu-row",
      disabled: row.off,
      onSelect: row.onChoose,
      "aria-keyshortcuts": spokenKeys(row.keys),
    };
    return row.chosen === undefined ? (
      <P.Item key={row.id} {...common}>
        {inside}
      </P.Item>
    ) : (
      <P.CheckboxItem key={row.id} {...common} checked={row.chosen}>
        {inside}
      </P.CheckboxItem>
    );
  });
}

export interface MenuProps {
  /** The button that opens it. */
  children: ReactElement;
  rows: readonly MenuRow[];
  /** Its name, when the button does not have one. */
  label?: string;
  /** What the rows are about, above them. */
  title?: string;
  align?: "start" | "end";
  width?: number;
  /** Moves the menu from the edge of its button. */
  shift?: number;
  gap?: number;
}

export function Menu({
  children,
  rows,
  label,
  title,
  align = "start",
  width,
  shift = 0,
  gap = 4,
}: MenuProps) {
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <Dropdown.Root>
      <Dropdown.Trigger ref={opener} asChild>
        {children}
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          className="ui-menu"
          align={align}
          alignOffset={shift}
          sideOffset={gap}
          collisionPadding={6}
          aria-label={label}
          style={{ width }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (opener.current) giveBack(opener.current);
          }}
          loop
        >
          {title && <Dropdown.Label className="ui-menu-title">{title}</Dropdown.Label>}
          <Rows parts={Dropdown} rows={rows} />
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

/**
 * Shift F10 asks for the menu of what has the focus. Linux and Windows make the event of a menu from
 * these keys and a Mac makes none, so the window makes it on every system, where they put theirs: at
 * the lower left corner of what has the focus. The menu key is the browser's on all three.
 */
function menuAtFocus(event: KeyboardEvent<HTMLElement>): void {
  const { key, shiftKey, ctrlKey, altKey, metaKey, target } = event;
  if (key !== "F10" || !shiftKey || ctrlKey || altKey || metaKey) return;
  if (event.defaultPrevented || !(target instanceof HTMLElement)) return;
  event.preventDefault();
  const { left, bottom } = target.getBoundingClientRect();
  target.dispatchEvent(
    new window.MouseEvent("contextmenu", {
      ...{ bubbles: true, cancelable: true },
      clientX: left,
      clientY: bottom - 1,
    }),
  );
}

/** The menu of the thing under the pointer. Shift F10 and the menu key open it at the focus. */
export const ContextMenu = ({
  children,
  rows,
  label,
}: Pick<MenuProps, "children" | "rows" | "label">) => (
  <Context.Root>
    <Context.Trigger asChild onKeyDown={menuAtFocus}>
      {children}
    </Context.Trigger>
    <Context.Portal>
      <Context.Content className="ui-menu" collisionPadding={6} aria-label={label} loop>
        <Rows parts={Context} rows={rows} />
      </Context.Content>
    </Context.Portal>
  </Context.Root>
);
