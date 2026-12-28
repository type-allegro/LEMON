import { memo } from "react";
import { AGENT_ORDER, AgentMarks, Cut, names, useNow } from "../../base/index.ts";
import type { Tool } from "../../../shared/journal.ts";
import { t } from "../../l10n/index.ts";
import type { Language } from "../../../shared/l10n.ts";
import type { TrackRow, Who } from "./calc/index.ts";
import { Lane } from "./Lane.tsx";
import { currentMoment } from "./moment.ts";
import { near, type LanePicture } from "./picture.ts";
import { headWord } from "./words.ts";

const isTool = (who: Who): who is Tool => AGENT_ORDER.some((tool) => tool === who);

interface HeadProps extends Pick<TrackRow, "who" | "state" | "since" | "ended" | "merged" | "cut"> {
  name: string;
  /** The earlier time that is shown, null for now. */
  at: number | null;
  language: Language;
}

/** Who works on the task, its name, and how long it does what it does. The minutes count alone. */
const Head = memo(function Head({ name, who, at, state, since, ended, merged, cut }: HeadProps) {
  const time = useNow(() => {
    const now = currentMoment();
    return headWord({ state, since, ended, merged, cut }, at ?? now, now);
  });
  const agents = who.filter(isTool);
  // `Stopped` says the state by itself.
  const isStopped = state === "stopped" || cut;
  const said = [name, !isStopped && t(`timeline.state.${state}`), time];
  return (
    <div
      className="timeline-head"
      role="rowheader"
      aria-label={said.filter(Boolean).join(", ")}
      data-names=""
    >
      <div className="timeline-name">
        {agents.length > 0 && <AgentMarks agents={agents} />}
        <Cut>{name}</Cut>
        {time !== "" && (
          <span
            className={names(
              "timeline-time",
              state === "waits" && "timeline-time-waits",
              isStopped && "timeline-time-stopped",
            )}
          >
            {time}
          </span>
        )}
      </div>
    </div>
  );
}, near);

export interface TrackProps {
  row: TrackRow;
  name: string;
  lanes: readonly LanePicture[];
  at: number | null;
  /** Its place among all tracks, from 1. */
  place: number;
  /** Tab goes to this one. */
  reached: boolean;
  language: Language;
}

/** One task: a row of the grid with its name and its lanes. */
export const Track = ({ row, name, lanes, at, place, reached, language }: TrackProps) => (
  <div
    className="timeline-track"
    role="row"
    aria-rowindex={place}
    aria-selected={row.chosen}
    tabIndex={reached ? 0 : -1}
    data-track={row.key}
    style={{ top: row.top, height: row.height }}
  >
    <Head
      {...{ name, at, language }}
      {...{ who: row.who, state: row.state, since: row.since, ended: row.ended }}
      merged={row.merged}
      cut={row.cut}
    />
    <div className="timeline-view">
      <div className="timeline-ground">
        {lanes.map((lane) => (
          <Lane key={lane.who} {...lane} language={language} />
        ))}
      </div>
    </div>
  </div>
);
