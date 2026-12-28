// The level Files (docs/desktop.md section 12.3): a box for each folder with its files as rows. A
// box, and in it a row, is drawn again only when it says something else than before (section 17).
import { memo, useMemo } from "react";
import { Icon } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { timeText } from "../timeline/calc/index.ts";
import { fitsOn } from "./calc/files.ts";
import type { Box, CallLine, Frame, Layout, Rect, Row, TestNumbers } from "./calc/types.ts";
import { visibleFiles } from "./calc/view.ts";
import { Grey, White } from "./Wires.tsx";
import {
  Aside,
  Doing,
  Letter,
  timeFor,
  timeForAll,
  tintsOf,
  wholeOf,
  type AtTime,
} from "./Marks.tsx";
import { same } from "./same.ts";

export const placeOf = ({ x, y, w, h }: Rect) => ({ left: x, top: y, width: w, height: h });

const Tests = ({ numbers }: { numbers: TestNumbers }) => {
  const { run, files, passed, failed } = numbers;
  const isWhole = run ? run.ok && run.passed === run.total : failed === 0 && passed > 0;
  if (!run && passed + failed === 0)
    return <span className="map-untested">{t("map.tests.none")}</span>;
  return (
    <>
      <i className="map-checked" data-state={isWhole ? "passed" : "failed"}>
        <Icon name={isWhole ? "check" : "x"} size={12} weight={2.4} />
      </i>
      <code>{run ? `${run.passed}/${run.total}` : `${passed}/${files}`}</code>
      {run && <code className="map-when">{timeText(run.at)}</code>}
    </>
  );
};

const markOf = (row: Row) => (row.kind === "file" ? row.mark : null);

interface RowProps extends AtTime {
  row: Row;
  /** The box it stands in. */
  box: string;
  /** The person chose this file. */
  isChosen: boolean;
  /** What it uses, where no white line says it. */
  used: readonly string[] | undefined;
  /** The width of the box. */
  width: number;
}

export const FileRow = memo(function FileRow(props: RowProps) {
  useLanguage();
  const { row, box, isChosen, used = [], width, at } = props;
  const place = { top: row.y - 1, height: row.h };
  if (row.kind === "tests")
    return (
      <div className="map-row" style={place}>
        <Tests numbers={row.numbers} />
      </div>
    );
  if (row.kind === "rest")
    return (
      <div className="map-row map-rest" style={place} data-open={box}>
        <span className="ui-cut">
          {t("map.rest", { count: row.files })}
          {row.changed > 0 && `, ${t("map.rest.changed", { count: row.changed })}`}
        </span>
      </div>
    );
  const { mark, path, label, dim } = row;
  const reach = mark?.reach?.how === "direct" ? mark.reach.names : null;
  const name = (reach ?? used)[0]?.replace(/\(\)$/, "");
  const hasRoom = name !== undefined && (reach !== null || fitsOn(width, label, mark, name));
  return (
    <div
      className="map-row"
      style={place}
      data-path={path}
      data-tip={[wholeOf(path, label), ...(reach ?? used)].filter(Boolean).join(", ") || undefined}
      data-dim={dim || undefined}
      {...tintsOf(mark, isChosen)}
    >
      <Letter mark={mark} />
      <code>{label}</code>
      <Aside mark={mark} calls={hasRoom ? name : undefined} />
      {mark?.work && (
        <p>
          <Doing work={mark.work} at={at} />
        </p>
      )}
    </div>
  );
}, same);

interface BoxProps extends AtTime {
  box: Box;
  rows: readonly Row[];
  chosen: string | null;
  used: Used;
}

const FileBox = memo(function FileBox({ box, rows, chosen, used, at }: BoxProps) {
  useLanguage();
  const { id, title, whole, kind, sum, dim, ghost } = box;
  return (
    <section
      className="map-box"
      style={placeOf(box)}
      data-dim={dim || undefined}
      data-ghost={ghost || undefined}
    >
      {title !== null && (
        <header>
          <code className="ui-cut" data-tip={whole ?? undefined}>
            {title}
          </code>
          {sum.next > 0 ? (
            <em className="map-next">{t("map.next")}</em>
          ) : (
            kind !== "folder" && <em>{sum.files}</em>
          )}
        </header>
      )}
      {rows.map((row) => (
        <FileRow
          key={row.kind === "file" ? row.path : row.kind}
          row={row}
          box={id}
          isChosen={row.kind === "file" && row.path === chosen}
          used={row.kind === "file" ? used[row.path] : undefined}
          width={box.w}
          at={timeFor(markOf(row), at)}
        />
      ))}
    </section>
  );
}, same);

export const Frames = memo(function Frames({
  frames,
  clusters,
}: {
  frames: readonly Frame[];
  /** Those that can be closed. */
  clusters: ReadonlySet<string>;
}) {
  return frames.map((frame) => (
    <div key={frame.id} className="map-frame" style={placeOf(frame)}>
      <code
        data-close={clusters.has(frame.id) ? frame.id : undefined}
        data-tip={frame.whole ?? undefined}
      >
        <span className="ui-cut">{frame.title}</span>
        {clusters.has(frame.id) && <Icon name="up" size={11} />}
      </code>
    </div>
  ));
});

type Used = Readonly<Record<string, readonly string[]>>;

/** What the callers of a line without a name use, for their rows. In the reach the rows say it. */
function usedOf(calls: readonly CallLine[]): Used {
  const used: Record<string, string[]> = {};
  for (const { label, callers } of calls)
    if (label === null)
      for (const { path, names } of callers)
        if (names.length > 0) (used[path] ??= []).push(...names);
  return used;
}

export function Files({
  layout,
  calls,
  part,
  chosen,
  clusters,
  isReach,
  at,
}: {
  layout: Layout;
  calls: readonly CallLine[];
  part: Rect;
  chosen: string | null;
  clusters: ReadonlySet<string>;
  isReach: boolean;
} & AtTime) {
  const seen = useMemo(() => visibleFiles(layout, part, calls), [layout, part, calls]);
  const used = useMemo(() => (isReach ? {} : usedOf(calls)), [calls, isReach]);
  return (
    <>
      <Frames frames={seen.frames} clusters={clusters} />
      <Grey wires={seen.wires} isQuiet={isReach} />
      {seen.boxes.map(({ box, rows }) => (
        <FileBox
          key={box.id}
          box={box}
          rows={rows}
          chosen={rows.some((row) => row.kind === "file" && row.path === chosen) ? chosen : null}
          used={pick(used, rows)}
          at={timeForAll(rows.map(markOf), at)}
        />
      ))}
      <White lines={seen.calls} />
    </>
  );
}

/** What concerns the rows of one box, so that the others stay as they are. */
function pick(used: Used, rows: readonly Row[]): Used {
  const own: Record<string, readonly string[]> = {};
  for (const row of rows) {
    const names = row.kind === "file" ? used[row.path] : undefined;
    if (row.kind === "file" && names) own[row.path] = names;
  }
  return own;
}
