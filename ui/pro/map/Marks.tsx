// The small signs of a file that every level of the map has (docs/desktop.md section 12.3): what
// changed, who works there and since when, and what the checks said.
import { AgentMarks, Counts, Cut, Elapsed, Icon, type IconName } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { timeText } from "../timeline/calc/index.ts";
import { fileName } from "./calc/project.ts";
import type { CheckMark, FileMark, Work } from "./calc/types.ts";
import { tintOf } from "./calc/marks.ts";
import { doesText, LETTERS } from "./words.ts";

/** What stands there at an earlier time counts up to it, and what goes on now counts by itself. */
export interface AtTime {
  at: number | null;
}

/**
 * The time a file is drawn for: only the minutes of work that goes on count up to it. Every other
 * file is the same at any time, and is not drawn again while the playhead moves (section 17).
 */
export const timeFor = (mark: FileMark | null, at: number | null): number | null =>
  mark?.work?.until === null ? at : null;

/** The same for what holds several files. */
export const timeForAll = (marks: readonly (FileMark | null)[], at: number | null) =>
  marks.some((mark) => timeFor(mark, at) !== null) ? at : null;

/** Who works on a file, what they do and for how long. */
export const Doing = ({ work, at }: { work: Work } & AtTime) => (
  <>
    <AgentMarks agents={work.who} />
    <Cut>{doesText(work)}</Cut>
    {work.until === null ? (
      <Elapsed since={work.since} at={at} />
    ) : (
      <time dateTime={new Date(work.until).toISOString()}>{timeText(work.until)}</time>
    )}
  </>
);

export const Letter = ({ mark }: { mark: FileMark | null }) => (
  <i className="map-letter" data-status={mark?.change?.status}>
    {mark?.change && LETTERS[mark.change.status]}
  </i>
);

const SIGNS: Record<CheckMark["state"], IconName> = {
  passed: "check",
  failed: "x",
  stale: "history",
};

/** What the last checks say of a file. `alone`: nothing else stands there, so their time fits. */
const Checked = ({ check, alone }: { check: CheckMark; alone: boolean }) => (
  <span className="map-checked" data-state={check.state}>
    <Icon name={SIGNS[check.state]} size={12} weight={2.2} />
    {alone && timeText(check.at)}
  </span>
);

/** What stands at the end of the row of a file. `calls`: what it uses where no line says it. */
export function Aside({ mark, calls }: { mark: FileMark | null; calls: string | undefined }) {
  const change = mark?.change ?? null;
  const hasCounts = change !== null && change.added + change.removed > 0;
  const { reach, later, check } = mark ?? {};
  return (
    <span className="map-aside">
      {calls !== undefined && <code className="map-uses">{calls}</code>}
      {reach?.how === "indirect" && <span className="map-indirect">{t("map.indirect")}</span>}
      {typeof later === "number" && <time>{t("map.later", { time: timeText(later) })}</time>}
      {hasCounts && <Counts added={change.added} removed={change.removed} />}
      {check && <Checked check={check} alone={!hasCounts && !reach && !later} />}
    </span>
  );
}

/** How a row, a card or a sheet is coloured, and for which agent. */
export function tintsOf(mark: FileMark | null, isChosen = false) {
  const tint = tintOf(mark);
  const isAgent = mark?.work?.who.length === 1 && tint === mark.work.who[0];
  return {
    "data-tint": isAgent ? "agent" : (tint ?? undefined),
    "data-agent": isAgent ? tint : undefined,
    "data-chosen": isChosen || undefined,
  };
}

/** The whole path at the pointer where the name was cut. */
export const wholeOf = (path: string, label: string): string | undefined =>
  label === fileName(path) ? undefined : path;
