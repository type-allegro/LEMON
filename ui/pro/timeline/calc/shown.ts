// Which event a clip shows at the pointer (docs/desktop.md section 12.5): a click selects it, and the
// words at the pointer are its own.
import type { AppEvent } from "../../../../shared/app.ts";
import type { DrawnClip } from "./draw.ts";
import { clipKindOf, eventIndex } from "./events.ts";
import type { Track } from "./model.ts";

/** The last event of the clip's kind up to `at`, else the first one of the clip. */
export function eventIn(
  track: Track,
  { who, kind, from }: Pick<DrawnClip, "who" | "kind" | "from">,
  at: number,
): AppEvent | null {
  const lane =
    track.whole?.who === who ? track.whole : track.lanes.find((known) => known.who === who);
  if (!lane) return null;
  const { events } = lane;
  const first = eventIndex(events, from);
  for (let i = eventIndex(events, at + 1) - 1; i >= first; i--)
    if (clipKindOf(events[i]!) === kind) return events[i]!;
  return events.slice(first).find((event) => clipKindOf(event) === kind) ?? null;
}
