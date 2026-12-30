// What stands in the rows, for the board and for the whole time in small.
import { useMemo, useRef } from "react";
import { tc } from "../../l10n/index.ts";
import { nameFrom } from "../../pro/data/names.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import { eventOf } from "../../pro/timeline/calc/index.ts";
import type { RowGroup } from "../../scene/clips.ts";
import type { Scene } from "../../scene/types.ts";
import { share } from "../../state/share.ts";
import { awaysOf, groupsOf, type Group, type Piece } from "./pieces.ts";

/** What did not change is the same object, so that it is not drawn again. */
export function useGroups(
  rows: readonly RowGroup[],
  { at, steps, calls, changed }: Scene,
  byFile = false,
): readonly Group[] {
  const model = useRecorded((recorded) => recorded.model);
  const known = useRef<readonly Group[]>(undefined);
  return useMemo(() => {
    const asked = (prompt: number) => {
      const event = eventOf(model, prompt);
      return event && nameFrom(tc(event.text));
    };
    const scene = { at, steps, calls, changed };
    const next = groupsOf(rows, { scene, asked, aways: awaysOf(model.events), byFile });
    return (known.current = share(known.current, next));
  }, [rows, at, steps, calls, changed, model, byFile]);
}

/** Whether a piece is drawn: at an earlier moment and without news nobody says what is to come. */
export const isShown = ({ look }: Piece, isPast: boolean, isAway: boolean): boolean =>
  look === "ahead" ? !isPast && !isAway : look !== "dropped" || !isPast;
