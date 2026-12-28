// The changed lines of many files under each other (docs/desktop.md section 12.7): each file has a
// heading and its lines with their numbers, in one column or side by side. Only the rows on screen
// are drawn, and the texts of a file are asked for when it comes near.
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { announce, Counts, Cut, DiffLine, Icon, names, VirtualList } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { Told } from "../asks/words.tsx";
import {
  anchorOf,
  indexOf,
  layoutOf,
  lineNear,
  nameOf,
  nextStop,
  rowOf,
  topOf,
  type LaidFile,
  type Layout,
  type RowName,
} from "./layout.ts";
import { compareTexts, type CodeLine } from "./lines.ts";
import {
  AROUND,
  briefOf,
  columnsOf,
  rowsOf,
  type Hidden,
  type LaidRow,
  type MarkedLine,
} from "./rows.ts";
import { useCopied } from "./select.ts";
import "./code.css";

export type CodeBody =
  /** `what`: what became of the file besides its lines, such as `New file`. */
  | { kind: "texts"; before: string; after: string; what: string | null }
  /** The texts are on their way or were not asked for. `lines`: about how many there will be. */
  | { kind: "wait"; lines: number }
  | { kind: "note"; text: ReactNode };

export interface CodeFile {
  /** Stays while the texts change. */
  id: string;
  path: string;
  head: ReactNode;
  /** The same object while nothing in it changes: it is compared only once. */
  body: CodeBody;
}

export interface CodeViewHandle {
  /** To the next change or the one before. */
  go: (step: 1 | -1) => void;
  /** The file and the line on screen. */
  where: () => { path: string; line: number } | null;
}

export interface CodeViewProps {
  ref?: Ref<CodeViewHandle>;
  label: string;
  files: readonly CodeFile[];
  split: boolean;
  /** The texts of a file that waits are needed. */
  onWant?: (id: string) => void;
  /** This file comes to the upper edge, once for each object that is given. */
  show?: { id: string } | null;
  place?: number;
  onPlace?: (top: number) => void;
}

// ---- what is worked out once for each file ----------------------------------------------------

type Texts = Extract<CodeBody, { kind: "texts" }>;
const compared = new WeakMap<Texts, { lines: CodeLine[]; columns: number }>();

function comparedOf(body: Texts) {
  let known = compared.get(body);
  if (!known) {
    const lines = compareTexts(body.before, body.after);
    const columns = lines.reduce((most, { text }) => Math.max(most, columnsOf(text)), 0);
    compared.set(body, (known = { lines, columns }));
  }
  return known;
}

const NOTHING: ReadonlySet<number> = new Set();
/** The places that were gone to: coming back to the view stays where it was left. */
const gone = new WeakSet<{ id: string }>();

function laidRows(body: CodeBody, opened: ReadonlySet<number>, split: boolean): LaidRow[] {
  if (body.kind === "note") return [{ ...body, key: "note" }];
  // As many lines as were changed, and those around them.
  if (body.kind === "wait") return [{ ...body, key: "wait", lines: body.lines + 2 * AROUND }];
  const rows = rowsOf(comparedOf(body).lines, opened, split);
  return rows.length > 0 ? rows : [{ kind: "note", key: "note", text: <Same /> }];
}
/** The rows of a file are kept: what is said in one reads the language itself. */
function Same() {
  useLanguage();
  return t("code.same");
}

interface Kept extends LaidFile {
  body: CodeBody;
  opened: ReadonlySet<number>;
  split: boolean;
}

/** The rows of every file. Those of a file stay the same objects while nothing of it changes. */
function useLaid(
  files: readonly CodeFile[],
  opened: ReadonlyMap<string, ReadonlySet<number>>,
  split: boolean,
): Layout {
  const kept = useRef<ReadonlyMap<string, Kept>>(new Map());
  const layout = useMemo(() => {
    const all = files.map(({ id, body }): Kept => {
      const open = opened.get(id) ?? NOTHING;
      const known = kept.current.get(id);
      const isSame = known?.body === body && known.opened === open && known.split === split;
      return isSame ? known : { id, body, opened: open, split, rows: laidRows(body, open, split) };
    });
    return layoutOf(all);
  }, [files, opened, split]);
  useLayoutEffect(() => {
    kept.current = new Map((layout.files as readonly Kept[]).map((file) => [file.id, file]));
  }, [layout]);
  return layout;
}

// ---- the rows ---------------------------------------------------------------------------------

/** A line longer than this is data. All of it would be drawn at once. */
const LONG = 5000;
const shortOf = (text: string) => (text.length > LONG ? `${text.slice(0, LONG)}…` : text);

/** A file is compared anew when it changed. Most of its lines say the same as before. */
function isSame(a: MarkedLine | null, b: MarkedLine | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.line.text === b.line.text &&
    a.line.sign === b.line.sign &&
    a.line.before === b.line.before &&
    a.line.after === b.line.after &&
    a.mark?.[0] === b.mark?.[0] &&
    a.mark?.[1] === b.mark?.[1]
  );
}

const Line = memo(function Line({ line, mark }: MarkedLine) {
  useLanguage();
  const { sign, text, before, after } = line;
  return (
    <DiffLine sign={sign} text={shortOf(text)} numbers={[before, after]} mark={mark ?? undefined} />
  );
}, isSame);

const Half = memo(
  function Half({ of, side }: { of: MarkedLine | null; side: "before" | "after" }) {
    useLanguage();
    return (
      <div className="code-half" data-side={side}>
        {of && (
          <DiffLine
            sign={of.line.sign}
            text={shortOf(of.line.text)}
            numbers={[of.line[side]]}
            mark={of.mark ?? undefined}
          />
        )}
      </div>
    );
  },
  (a, b) => a.side === b.side && isSame(a.of, b.of),
);

interface PlaceProps {
  file: string;
  hidden: Hidden | null;
  /** Without one it says how many lines are folded there. */
  text?: string;
  what?: string | null;
  onOpen: (file: string, id: number) => void;
}

/** Where a part of the file stands. What is folded there opens with a press. */
const Place = memo(function Place({ file, hidden, text, what, onOpen }: PlaceProps) {
  useLanguage();
  const inside = (
    <>
      {hidden && <Icon name="right" size={12} weight={2} />}
      <span>{text ?? t("code.rest", { count: hidden?.lines ?? 0 })}</span>
      {what && <em>{what}</em>}
    </>
  );
  if (!hidden) return <p className="code-place">{inside}</p>;
  return (
    <button
      type="button"
      className="code-place"
      aria-label={t("code.open", { count: hidden.lines })}
      data-tip={t("code.open", { count: hidden.lines })}
      onClick={() => onOpen(file, hidden.id)}
    >
      {inside}
    </button>
  );
});

/** A quick scroll goes over many files. Only one that stays on screen is asked for. */
const STAYS_MS = 60;

function Wait({ onWant }: { onWant: () => void }) {
  const want = useRef(onWant);
  useLayoutEffect(() => {
    want.current = onWant;
  });
  useEffect(() => {
    const timer = setTimeout(() => want.current(), STAYS_MS);
    return () => clearTimeout(timer);
  }, []);
  return <p className="code-note">{t("parts.loading")}</p>;
}

// ---- the whole --------------------------------------------------------------------------------

export function CodeView({
  ref,
  label,
  files,
  split,
  onWant,
  show = null,
  place,
  onPlace,
}: CodeViewProps) {
  const [opened, setOpened] = useState<ReadonlyMap<string, ReadonlySet<number>>>(new Map());
  const [at, setAt] = useState<RowName | null>(null);
  const layout = useLaid(files, opened, split);
  const { tops } = layout;
  const frame = useRef<HTMLDivElement>(null);
  const box = () => frame.current?.querySelector<HTMLElement>(".ui-virtual") ?? null;
  /** Where the list stood at the last look, and what must stay in its place there. */
  const seen = useRef<{ top: number; anchor: ReturnType<typeof anchorOf> }>({
    top: 0,
    anchor: null,
  });
  const copied = useCopied(frame, layout);

  const look = () => {
    const list = box();
    if (!list) return;
    const top = list.scrollTop;
    seen.current = { top, anchor: anchorOf(layout, top, list.clientHeight) };
    // Side by side the numbers stay and the texts of both sides go aside together (code.css).
    if (split) frame.current?.style.setProperty("--code-aside", `${list.scrollLeft}px`);
  };
  const scrollTo = (top: number) => {
    const list = box();
    if (!list || Math.abs(list.scrollTop - top) < 1) return;
    list.scrollTop = top;
    // The browser tells it with the next picture, which would be one without the new rows.
    list.dispatchEvent(new Event("scroll"));
  };

  // Rows that came or went above what is on screen must not move it.
  const drawn = useRef(layout);
  useLayoutEffect(() => {
    if (drawn.current === layout) return;
    drawn.current = layout;
    const { top, anchor } = seen.current;
    const next = anchor && topOf(layout, anchor);
    // Most texts come below. Asking the page where it stands would lay all of it out each time.
    if (next === top) return;
    if (next !== null) scrollTo(next);
    look();
  });
  useLayoutEffect(() => {
    if (show === null || gone.has(show)) return;
    const index = indexOf(layout, { file: show.id, key: null });
    if (index < 0) return;
    gone.add(show);
    setAt(null);
    scrollTo(tops[index]!);
  });

  /** The change that up and down went to, while it is on screen. */
  const placeIn = ({ scrollTop, clientHeight }: HTMLElement): number | null => {
    const index = at === null ? -1 : indexOf(layout, at);
    if (index < 0) return null;
    const top = tops[index]!;
    return top >= scrollTop && top < scrollTop + clientHeight ? index : null;
  };

  useImperativeHandle(ref, () => ({
    go(step) {
      const list = box();
      if (!list) return;
      const next = nextStop(layout, placeIn(list), list.scrollTop, step);
      if (next === null) return;
      const { file, row } = rowOf(layout, next);
      setAt(row ? { file: file.id, key: row.key } : null);
      // The lines around the change come with it, and the line that says where it stands.
      const above = row ? Math.min(next, AROUND + 1) : 0;
      scrollTo(tops[next - above]!);
      const { line } = lineNear(layout, next);
      const path = files.find(({ id }) => id === file.id)?.path ?? "";
      announce(t("code.at", { path, line }), "code");
    },
    where() {
      const list = box();
      if (!list || files.length === 0) return null;
      const now = placeIn(list);
      const first = tops.findIndex((top) => top >= list.scrollTop);
      const { file, line } = lineNear(layout, now ?? Math.min(first, tops.length - 2));
      return { path: files.find(({ id }) => id === file)!.path, line };
    },
  }));

  const open = useCallback((file: string, id: number) => {
    setOpened((all) => new Map(all).set(file, new Set(all.get(file)).add(id)));
    // The button that was pressed is gone; the keys go on in the lines.
    frame.current?.querySelector<HTMLElement>(".ui-virtual")?.focus({ preventScroll: true });
  }, []);
  const bodyOf = (id: string) => files.find((file) => file.id === id)?.body;

  const row = (index: number) => {
    const { file, row } = rowOf(layout, index);
    if (row === null) return files[layout.files.indexOf(file)]!.head;
    const isAt = at !== null && at.file === file.id && at.key === row.key;
    const inside = (() => {
      switch (row.kind) {
        case "line":
          return <Line line={row.line} mark={row.mark} />;
        case "pair":
          return (
            <div className="code-pair">
              <Half of={row.before} side="before" />
              <Half of={row.after} side="after" />
            </div>
          );
        case "wait":
          return <Wait onWant={() => onWant?.(file.id)} />;
        case "note":
          return <p className="code-note">{row.text}</p>;
        case "rest":
          return <Place file={file.id} hidden={row.hidden} onOpen={open} />;
        case "place": {
          const body = file.rows[0] === row ? bodyOf(file.id) : undefined;
          return (
            <Place
              file={file.id}
              hidden={row.hidden}
              text={row.text}
              what={body?.kind === "texts" ? body.what : null}
              onOpen={open}
            />
          );
        }
      }
    })();
    return isAt ? <div className="code-at">{inside}</div> : inside;
  };

  const heightAt = useMemo(() => (index: number) => tops[index + 1]! - tops[index]!, [tops]);
  const columns = useMemo(
    () =>
      files.reduce(
        (most, { body }) =>
          body.kind === "texts" ? Math.max(most, Math.min(LONG, comparedOf(body).columns)) : most,
        0,
      ),
    [files],
  );
  return (
    <div
      ref={frame}
      className={names("code-view", split && "code-split")}
      style={{ "--code-columns": columns } as CSSProperties}
      {...copied}
    >
      <VirtualList
        label={label}
        count={tops.length - 1}
        height={heightAt}
        row={row}
        rowKey={(index) => {
          const { file, key } = nameOf(layout, index);
          return `${file} ${key ?? ""}`;
        }}
        place={place}
        onPlace={(top) => {
          look();
          onPlace?.(top);
        }}
      />
    </div>
  );
}

/** The heading of a file: its path, its numbers, why it was changed, what can be done with it. */
export const CodeHead = ({
  title,
  isPath = true,
  start,
  added,
  removed,
  why,
  children,
}: {
  /** The path, or what the lines belong to where all are of one file. */
  title: string;
  isPath?: boolean;
  /** What stands before it, such as the mark of an agent. */
  start?: ReactNode;
  added: number;
  removed: number;
  why?: string | null;
  children?: ReactNode;
}) => (
  <header className="code-head">
    {start}
    <h3 data-path={isPath || undefined}>
      <Cut>{title}</Cut>
    </h3>
    <Counts added={added} removed={removed} />
    {why ? (
      <Cut className="code-why">
        <Told>{why}</Told>
      </Cut>
    ) : (
      <span className="ui-space" />
    )}
    {children}
  </header>
);

// ---- a few lines without numbers --------------------------------------------------------------

/** So many lines are drawn at once. What a file has more is said. */
const SMALL = 400;

/** The changed lines of one file in a small box. A line stands where unchanged ones are left out. */
export function SmallCode({
  label,
  before,
  after,
}: {
  label: string;
  before: string;
  after: string;
}) {
  const lines = useMemo(() => briefOf(compareTexts(before, after)), [before, after]);
  const more = lines.length - SMALL;
  return (
    // Long lines are read by scrolling, also with the keys.
    <div className="code-small" tabIndex={0} role="group" aria-label={label}>
      {lines
        .slice(0, SMALL)
        .map((line, i) =>
          line ? <DiffLine key={i} sign={line.sign} text={shortOf(line.text)} /> : <hr key={i} />,
        )}
      {more > 0 && <p>{t("code.more", { count: more })}</p>}
    </div>
  );
}
