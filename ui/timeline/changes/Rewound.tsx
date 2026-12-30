// What stands at the top of a tab while an earlier moment is looked at: which one, and the way back to
// now (`RewNote` of the reference).
import { clockTime } from "../../kit/time.ts";
import { KitButton } from "../../kit/KitButton.tsx";
import { tip } from "../../base/Tooltip.tsx";
import { t } from "../../l10n/index.ts";
import { useTimeline } from "../state.ts";
import { widthOf } from "./room.ts";
import "./rewound.css";

const wordsOf = (at: number) => t("timeTabs.rewound", { time: clockTime(at) });

/** How much of a line it takes. */
export const rewoundWide = (at: number): number =>
  widthOf(wordsOf(at)) + 10 + widthOf(t("timeTabs.now"), 13) + 20;

/** `room`: the pixels there are for it. With too few of them only the way back is left. */
export function Rewound({ at, room = Infinity }: { at: number; room?: number }) {
  const isShort = rewoundWide(at) > room;
  return (
    <span className="tl-rewound">
      {!isShort && <b>{wordsOf(at)}</b>}
      <KitButton
        kind="dark"
        small
        {...(isShort && tip(wordsOf(at)))}
        onClick={() => useTimeline.getState().set({ at: null })}
      >
        {t("timeTabs.now")}
      </KitButton>
    </span>
  );
}
