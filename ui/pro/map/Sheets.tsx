// The level Code (docs/desktop.md section 12.3): a sheet for each changed file with its lines, and
// the calls between them from name to name.
import { Fragment, memo, useEffect, useMemo } from "react";
import { AgentMarks, Counts, names, None } from "../../base/index.ts";
import { codeParts } from "../../base/code.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { diffHunks } from "../../model/diff.ts";
import { useLoaded } from "../../state/loaded.ts";
import type { ChangeScope } from "../../../shared/changes.ts";
import type { Tool } from "../../../shared/journal.ts";
import { timeText } from "../timeline/calc/index.ts";
import type { CodeLayout, Sheet, SheetRow } from "./calc/code.ts";
import type { Rect } from "./calc/types.ts";
import { visibleCode } from "./calc/view.ts";
import { placeOf } from "./Files.tsx";
import { putLines } from "./lines.ts";
import { Doing, timeFor, tintsOf, wholeOf, type AtTime } from "./Marks.tsx";
import { same } from "./same.ts";
import { Ways } from "./Wires.tsx";

type LineRow = SheetRow & { kind: "line" };

/** The words of a line with their colours. The names a call leads from or to stand out. */
function Words({ text, marked }: { text: string; marked: LineRow["names"] }) {
  let at = 0;
  return codeParts(text).map(({ kind, text: word }, i) => {
    const [start, end] = [at, at + word.length];
    at = end;
    const cuts = marked.filter(({ from, to }) => from < end && to > start);
    const className = kind === "plain" ? undefined : `ui-code-${kind}`;
    if (cuts.length === 0 && !className) return <Fragment key={i}>{word}</Fragment>;
    let next = start;
    return (
      <span key={i} className={className}>
        {cuts.map(({ from, to }) => {
          const before = text.slice(next, Math.max(next, from));
          const name = text.slice(Math.max(next, from), Math.min(end, to));
          next = Math.min(end, to);
          return (
            <Fragment key={from}>
              {before}
              <mark>{name}</mark>
            </Fragment>
          );
        })}
        {text.slice(next, end)}
      </span>
    );
  });
}

const SIGN = { add: "+", del: "−", ctx: "" } as const;

const CodeRow = memo(function CodeRow({ row, path }: { row: SheetRow; path: string }) {
  useLanguage();
  const place = { top: row.y - 1 };
  if (row.kind === "line")
    return (
      <div
        className={names(
          "ui-diff-line map-line",
          row.type === "add" && "ui-added",
          row.type === "del" && "ui-removed",
        )}
        data-numbers={1}
        style={place}
      >
        <u>{row.type !== "del" && row.line > 0 && row.line}</u>
        <s>{SIGN[row.type]}</s>
        <span data-tip-cut="">
          <Words text={row.text} marked={row.names} />
        </span>
      </div>
    );
  if (row.kind === "gap")
    return (
      <div className="map-line map-gap" style={place}>
        {t("map.gap", { count: row.lines })}
      </div>
    );
  return (
    <div className="map-line map-gap" style={place} data-open={path}>
      {t(row.kind === "above" ? "map.lines.above" : "map.lines.rest", { count: row.changed })}
    </div>
  );
}, same);

/** Who changed a file last and when. */
export interface LastChange {
  who: readonly Tool[];
  at: number;
}

interface SheetProps extends AtTime {
  sheet: Sheet;
  isChosen: boolean;
  last: LastChange | undefined;
  /** `blank`: its lines are on the way. */
  lines: "ready" | "blank" | "failed";
}

const CodeSheet = memo(function CodeSheet({ sheet, isChosen, last, lines, at }: SheetProps) {
  useLanguage();
  const { path, label, change, mark, rows } = sheet;
  return (
    <section
      className="map-sheet"
      style={placeOf(sheet)}
      data-path={path}
      data-dim={mark?.reach?.how === "none" || undefined}
      {...tintsOf(mark, isChosen)}
    >
      <header data-tip={wholeOf(path, label)}>
        <code>{label}</code>
        {change && <Counts added={change.added} removed={change.removed} />}
        <span className="map-state">
          {mark?.work ? (
            <Doing work={mark.work} at={at} />
          ) : mark?.next ? (
            <span className="map-next">{t("map.next")}</span>
          ) : (
            last && (
              <>
                <AgentMarks agents={last.who} />
                <time dateTime={new Date(last.at).toISOString()}>{timeText(last.at)}</time>
              </>
            )
          )}
        </span>
      </header>
      {lines === "failed" && <None>{t("map.code.failed")}</None>}
      {lines === "ready" && rows.map((row) => <CodeRow key={row.y} row={row} path={path} />)}
    </section>
  );
}, same);

export interface Wanted {
  /** Under which the lines are kept (`linesKey`). */
  key: string;
  path: string;
  /** Another number asks again: the file was changed since. */
  changed: number;
}

/** Reads the changed lines of one file, while its sheet is on screen. */
function Read({ project, scope, of }: { project: string; scope: ChangeScope; of: Wanted }) {
  const { key, path, changed } = of;
  const { data, state } = useLoaded(
    "changes.file",
    { workspace: project, scope, path },
    { changed },
  );
  useEffect(() => {
    if (data) putLines(key, diffHunks(data.baseText ?? "", data.headText ?? ""));
    else if (state === "failed") putLines(key, "failed");
  }, [data, state, key]);
  return null;
}

export function Sheets({
  layout,
  part,
  chosen,
  project,
  scope,
  wanted,
  linesOf,
  lastOf,
  at,
}: {
  layout: CodeLayout;
  part: Rect;
  chosen: string | null;
  project: string;
  scope: ChangeScope;
  /** What to read for the sheets that show changes of the day. */
  wanted: ReadonlyMap<string, Wanted>;
  linesOf: (path: string) => SheetProps["lines"];
  lastOf: ReadonlyMap<string, LastChange>;
} & AtTime) {
  const { sheets, lines } = useMemo(() => visibleCode(layout, part), [layout, part]);
  return (
    <>
      {sheets.map((sheet) => {
        const { path } = sheet;
        const read = wanted.get(path);
        return (
          <Fragment key={path}>
            {read && <Read project={project} scope={scope} of={read} />}
            <CodeSheet
              sheet={sheet}
              isChosen={path === chosen}
              last={lastOf.get(path)}
              lines={linesOf(path)}
              at={timeFor(sheet.mark, at)}
            />
          </Fragment>
        );
      })}
      <Ways
        ways={lines.map(({ from, to, name, points, tip }) => ({
          key: `${from} ${to} ${name}`,
          points,
          tip,
        }))}
      />
    </>
  );
}
