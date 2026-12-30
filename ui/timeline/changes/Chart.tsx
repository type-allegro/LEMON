// The changes of the day by file and time (SPEC.md 8.9): down the side the files of each set, across
// the time, and one bar for each set over its files.
import { useMemo } from "react";
import type { ChangeSet } from "../../../shared/app.ts";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { isAway, Where } from "../../where/index.ts";
import { axisOf, type Axis } from "./axis.ts";
import { widthOf } from "./room.ts";
import { baseOf, blocksOf, labelOf, rowHeight, whoOf, type Block, type DaySet } from "./sets.ts";
import "./chart.css";

/** The names of the files stand left of this. */
const LEFT = 190;
const EDGE = 24;
/** The ruler, the top of the bands of the pauses and the first row. */
const TOP = { ruler: 20, pause: 44, rows: 68 } as const;

/** The parts of a set that name it: beside its bar, in the list and for a screen reader. */
export interface Named {
  set: DaySet;
  name: string;
}

/** For what is drawn of a set: that of a computer that is away has no colour. */
export const awayOf = ({ far }: DaySet): "" | undefined =>
  isAway(far?.place ?? null) ? "" : undefined;

/** The colours of a set: those of its agents, one below the other in the order they came. */
export const Bar = ({ set }: { set: ChangeSet }) => (
  <>
    {whoOf(set).map((who) => (
      <i key={who} className={`tl-bar-part kit-of-${who}`} />
    ))}
  </>
);

export const tagOf = ({ reverted }: ChangeSet): string | null =>
  reverted ? t("timeTabs.tag.undone") : null;

/** The label of a computer beside a name: its mark, the gap before it, and the most of its name. */
const PLACE = { mark: 24, most: 150 } as const;

function Mark({
  block: { set, first, rows },
  name,
  axis,
  width,
  row,
  chosen,
  choose,
}: {
  block: Block;
  name: string;
  axis: Axis;
  width: number;
  row: number;
  chosen: boolean;
  choose: () => void;
}) {
  const x = axis.at(set.at);
  const top = TOP.rows + first * row;
  const time = clockTime(set.at);
  const tag = tagOf(set);
  const place = set.far?.place ?? null;
  const placed = place ? Math.min(PLACE.most, widthOf(place.name, 13.5) + PLACE.mark) : 0;
  const wide = widthOf(name, 14.5) + 50 + (tag === null ? 0 : widthOf(tag, 13.5) + 16) + placed;
  const label = labelOf(x, wide, axis, width);
  return (
    <>
      <button
        type="button"
        className={names("tl-bar", chosen && "tl-bar-on", set.reverted && "tl-bar-undone")}
        style={{ left: x - 7, top: top + 3, height: rows.length * row - 6 }}
        aria-label={[time, name, tag, place?.name].filter(Boolean).join(" ")}
        aria-pressed={chosen}
        data-away={awayOf(set)}
        onClick={choose}
      >
        <Bar set={set} />
      </button>
      {/* The same again for the pointer: the bar has the name for the keys. */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className={names(
          "tl-name",
          chosen && "tl-name-on",
          label.side === "left" && "tl-name-left",
        )}
        style={{ left: label.x, top: top + 1, lineHeight: `${row - 2}px`, maxWidth: label.most }}
        data-tip-cut=""
        onClick={choose}
      >
        <i>{time}</i>
        {name}
        {tag !== null && <em>{tag}</em>}
        <Where place={place} className="tl-name-where" />
      </button>
    </>
  );
}

export interface ChartProps {
  sets: readonly Named[];
  chosen: DaySet;
  width: number;
  /** So much of the ruler is taken at the right by what stands there. */
  taken: number;
  choose: (set: DaySet) => void;
}

/** How high it is, which everything below it needs. */
export const chartHeight = (sets: readonly Named[]): number => {
  const rows = blocksOf(sets.map(({ set }) => set)).reduce((sum, one) => sum + one.rows.length, 0);
  return TOP.rows + rows * rowHeight(rows);
};

export function Chart({ sets, chosen, width, taken, choose }: ChartProps) {
  const blocks = useMemo(() => blocksOf(sets.map(({ set }) => set)), [sets]);
  const axis = useMemo(
    () =>
      axisOf(
        sets.map(({ set }) => set.at),
        LEFT,
        width - LEFT - EDGE,
      ),
    [sets, width],
  );
  const count = blocks.reduce((sum, { rows }) => sum + rows.length, 0);
  const row = rowHeight(count);
  const end = TOP.rows + count * row;
  /** Half of a time, and what it keeps from the button. */
  const free = width - EDGE - (taken > 0 ? taken + 24 + 8 : 0);
  return (
    <div className="tl-chart" style={{ height: end }}>
      <div className="tl-ruler" style={{ top: TOP.ruler }} aria-hidden="true">
        {axis.ticks.map(
          ({ at, x }) =>
            x < free && (
              <span key={at} style={{ left: x }}>
                {clockTime(at)}
              </span>
            ),
        )}
        {axis.pauses.map(({ x, width: wide }) => (
          <span key={x} style={{ left: x + wide / 2 }}>
            {t("timeTabs.pause")}
          </span>
        ))}
      </div>
      {blocks.map(({ key, set, first, rows }) => (
        <ul key={key} aria-label={sets.find((one) => one.set === set)?.name}>
          {rows.map(({ path, more }, i) => (
            <li
              key={path ?? ""}
              className={names("tl-file", set === chosen && "tl-file-on")}
              style={{ top: TOP.rows + (first + i) * row, height: row }}
            >
              {path === null ? (
                more > 0 && (
                  <span className="tl-file-more">{t("changes.files.more", { count: more })}</span>
                )
              ) : (
                <span {...tip(path)}>{baseOf(path)}</span>
              )}
            </li>
          ))}
        </ul>
      ))}
      <i className="tl-chart-end" style={{ top: end }} />
      {axis.pauses.map(({ x, width: wide }) => (
        <i
          key={x}
          className="tl-pause"
          style={{ left: x, top: TOP.pause, width: wide, height: end - TOP.pause }}
        />
      ))}
      {blocks.map((block, i) => (
        <Mark
          key={block.key}
          block={block}
          name={sets[i]!.name}
          {...{ axis, width, row }}
          chosen={block.set === chosen}
          choose={() => choose(block.set)}
        />
      ))}
    </div>
  );
}
