import { memo } from "react";
import { Icon, names } from "../../base/index.ts";
import type { Language } from "../../../shared/l10n.ts";
import { timeText, type Who } from "./calc/index.ts";
import { isStrong, near, type ClipPicture, type LanePicture } from "./picture.ts";
import { clipWord, kindWord, whoWord } from "./words.ts";

/** The colours of a lane: those of its agent, or the plain ones of the person and of LEMON. */
const agentOf = (who: Who) => (who === "person" || who === "other" ? undefined : who);
const toneOf = (on: ClipPicture["kind"] | null, strong: boolean) =>
  on === "wait" ? "timeline-waits" : strong ? "timeline-strong" : undefined;

/** Its place counts from the origin of the picture. An edge that is not said moves with the time. */
function Clip({ kind, from, left, right, top, height, low, word, mark, late }: ClipPicture) {
  const edges = {
    ...(left !== null && { "--timeline-from": `${left.toFixed(2)}px` }),
    ...(right !== null && { "--timeline-to": `${right.toFixed(2)}px` }),
  };
  return (
    <span
      className={names(
        "timeline-clip",
        toneOf(kind, isStrong(kind)),
        low && "timeline-low",
        late && "timeline-late",
      )}
      style={{ ...edges, top, height }}
      data-kind={kind}
      data-from={from}
      data-tip=""
    >
      {(word || mark !== null) && (
        <b>
          {word && kindWord(kind)}
          {mark !== null && (
            <Icon name={mark === "passed" ? "check" : "x"} size={11} weight={2.6} />
          )}
        </b>
      )}
    </span>
  );
}

export interface LaneProps extends LanePicture {
  /** The words on the clips are in it. */
  language: Language;
}

/** What one agent did in a track: its clips, and a tick for each recorded event. */
export const Lane = memo(function Lane({ who, clips, ticks }: LaneProps) {
  const said = clips
    .filter(({ id }) => !id.endsWith(":rest"))
    .map((clip) => `${clipWord(clip)} ${timeText(clip.from)}`)
    .join(", ");
  return (
    <div
      className="timeline-lane"
      role="gridcell"
      aria-label={said === "" ? whoWord(who) : `${whoWord(who)}: ${said}`}
      data-agent={agentOf(who)}
      data-who={who}
    >
      {clips.map((clip) => (
        <Clip key={clip.id} {...clip} />
      ))}
      {ticks.map(({ event, count, left, top, low, on, strong, late }) => (
        <i
          key={event}
          className={names(
            "timeline-tick",
            on === null ? "timeline-bare" : toneOf(on, strong),
            low && "timeline-low",
            late && "timeline-late",
          )}
          style={{ left: `${left.toFixed(2)}px`, top }}
          data-event={event}
          data-count={count}
          data-tip=""
        />
      ))}
    </div>
  );
}, near);
