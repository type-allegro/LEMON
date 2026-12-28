// A list that draws only the rows on screen, for the thousands of rows of a long diff, a tree or the
// events (docs/desktop.md section 9.4).
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { names } from "./names.ts";
import "./VirtualList.css";

/** Rows drawn above and below what is on screen, so a quick scroll does not show a gap. */
const MORE = 8;

/** The index of the row at `y`: the last one that begins there or above. */
export function rowAt(tops: Float64Array, y: number): number {
  let low = 0;
  let high = tops.length - 2;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((tops[middle] ?? 0) <= y) low = middle;
    else high = middle - 1;
  }
  return Math.max(0, low);
}

/** Where each row begins, and behind the last one where it ends. */
export function topsOf(count: number, height: number | ((index: number) => number)): Float64Array {
  const tops = new Float64Array(count + 1);
  for (let i = 0; i < count; i++)
    tops[i + 1] = (tops[i] ?? 0) + (typeof height === "number" ? height : height(i));
  return tops;
}

/** What a row is in a tree. */
export interface TreeRow {
  /** 1 at the top. */
  level: number;
  /** Whether the rows below it are shown; absent for a row that can have none. */
  open?: boolean;
  /** Its number among the rows of the same parent, from 1, and how many these are. */
  place: number;
  of: number;
}

export interface VirtualListProps {
  label: string;
  count: number;
  /** The height of a row in pixels. A function must stay the same one while the heights do. */
  height: number | ((index: number) => number);
  row: (index: number) => ReactNode;
  /** A key that stays with a row when others come before it. */
  rowKey?: (index: number) => string | number;
  /** With `onActive`, rows can be chosen: the arrow keys move this one, Enter opens it. */
  active?: number | null;
  onActive?: (index: number) => void;
  onOpen?: (index: number) => void;
  /** The list is a tree: what each row is in it. There `active` comes into view when it is another row. */
  tree?: (index: number) => TreeRow;
  /** The row that is chosen, where the arrow keys move `active` without choosing it. */
  chosen?: number | null;
  /** Hears a key before the list does. True when it took it. */
  onKey?: (event: KeyboardEvent) => boolean;
  /** A click on a row in the place of `onActive` and `onOpen`. `times`: 2 for a double click. */
  onPress?: (index: number, times: number) => void;
  /** Where the list was left, and what keeps it (`usePlace` in ui/state/view.ts). */
  place?: number;
  onPlace?: (top: number) => void;
  className?: string;
}

export function VirtualList({
  label,
  count,
  height,
  row,
  rowKey = (index) => index,
  active = null,
  onActive,
  onOpen,
  tree,
  chosen = active,
  onKey,
  onPress,
  place,
  onPlace,
  className,
}: VirtualListProps) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState({ top: place ?? 0, height: 0 });
  const tops = useMemo(() => topsOf(count, height), [count, height]);

  const look = useCallback(() => {
    const { current } = box;
    if (current) setSeen({ top: current.scrollTop, height: current.clientHeight });
  }, []);

  const first = useRef(place ?? 0);
  useLayoutEffect(() => {
    const { current } = box;
    if (!current) return;
    current.scrollTop = first.current;
    look();
    const size = new ResizeObserver(look);
    size.observe(current);
    return () => size.disconnect();
  }, [look]);

  const from = Math.max(0, rowAt(tops, seen.top) - MORE);
  const to = Math.min(count, rowAt(tops, seen.top + seen.height) + 1 + MORE);

  const bring = (index: number) => {
    const { current } = box;
    if (!current || count === 0) return;
    const top = tops[index] ?? 0;
    const bottom = tops[index + 1] ?? 0;
    if (top < current.scrollTop) current.scrollTop = top;
    else if (bottom > current.scrollTop + current.clientHeight)
      current.scrollTop = bottom - current.clientHeight;
    // At once, not with the scroll event: a screen reader is told a row that is drawn.
    look();
  };
  // In a tree another row can become the active one from outside. One that only moved, because rows
  // came before it, does not take the list along, and a list that comes back stays where it was left.
  const activeKey = tree && active !== null ? rowKey(active) : null;
  const shown = useRef(place === undefined ? null : activeKey);
  useLayoutEffect(() => {
    if (activeKey !== null && activeKey !== shown.current) bring(active!);
    shown.current = activeKey;
  });

  const choose = (index: number) => {
    const next = Math.max(0, Math.min(count - 1, index));
    if (!box.current || count === 0) return;
    bring(next);
    onActive?.(next);
  };
  const keys = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget || !onActive) return;
    if (onKey?.(event)) return event.preventDefault();
    const at = active ?? -1;
    const page = Math.max(1, rowAt(tops, seen.top + seen.height) - rowAt(tops, seen.top) - 1);
    const next = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      PageDown: at + page,
      PageUp: at - page,
      Home: 0,
      End: count - 1,
    }[event.key];
    if (next !== undefined) choose(next);
    else if (event.key === "Enter" && active !== null) onOpen?.(active);
    else return;
    event.preventDefault();
  };

  const choice = onActive !== undefined;
  const rows: ReactNode[] = [];
  for (let index = from; index < to; index++) {
    const node = tree?.(index);
    rows.push(
      <div
        key={rowKey(index)}
        id={`${id}-${index}`}
        role={!choice ? "listitem" : tree ? "treeitem" : "option"}
        className="ui-virtual-row"
        aria-level={node?.level}
        aria-expanded={node?.open}
        aria-posinset={node?.place ?? index + 1}
        aria-setsize={node?.of ?? count}
        aria-selected={choice ? index === chosen : undefined}
        data-active={(choice && index === active) || undefined}
        style={{ top: tops[index], height: (tops[index + 1] ?? 0) - (tops[index] ?? 0) }}
        onClick={
          choice
            ? ({ detail }) => {
                if (onPress) return onPress(index, detail);
                onActive(index);
                onOpen?.(index);
              }
            : undefined
        }
      >
        {row(index)}
      </div>,
    );
  }

  const drawn = active !== null && active >= from && active < to;
  /** The row the keys are at is in sight: it has the ring then (section 15.4). */
  const isAt =
    choice &&
    drawn &&
    (tops[active + 1] ?? 0) > seen.top &&
    (tops[active] ?? 0) < seen.top + seen.height;
  return (
    <div
      ref={box}
      className={names("ui-virtual", className)}
      role={!choice ? "list" : tree ? "tree" : "listbox"}
      aria-label={label}
      aria-activedescendant={choice && drawn ? `${id}-${active}` : undefined}
      data-at={isAt || undefined}
      tabIndex={0}
      onKeyDown={keys}
      onFocus={({ currentTarget, target }) => {
        // The ring stands around the row the keys are at, so that one has to be in sight.
        if (target === currentTarget && choice && active !== null)
          if (currentTarget.matches(":focus-visible")) bring(active);
      }}
      onScroll={() => {
        look();
        if (box.current) onPlace?.(box.current.scrollTop);
      }}
    >
      <div role="presentation" className="ui-virtual-all" style={{ height: tops[count] }}>
        {rows}
      </div>
    </div>
  );
}
