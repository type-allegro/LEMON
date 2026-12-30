// The time board with its rows below, the bar of the zoom and the whole time in small, at the places
// they have in the reference (docs/design/canvas-timeline/SPEC.md chapter 17). What stands round them
// is not theirs and is left empty. It is not part of the product.
import { createRoot } from "react-dom/client";
import "../../../ui/base/theme.css";
import "../../../ui/base/base.css";
import "../../../ui/base/fonts.css";
import { announce, Announcer } from "../../../ui/base/Announcer.tsx";
import { loadFonts } from "../../../ui/base/fonts.ts";
import { names } from "../../../ui/base/names.ts";
import { Tooltips } from "../../../ui/base/Tooltip.tsx";
import { LOOK } from "../../../ui/kit/look.ts";
import { useLanguage } from "../../../ui/l10n/react.ts";
import { startData } from "../../../ui/state/data.ts";
import { listen } from "../../../ui/state/events.ts";
import { startFocus } from "../../../ui/state/focus.ts";
import { startKeys } from "../../../ui/state/keys.ts";
import { startLook } from "../../../ui/state/look.ts";
import { startTelling } from "../../../ui/state/tell.ts";
import "../../../ui/timeline/timeline.css";
import { Board } from "../../../ui/timeline/board/Board.tsx";
import { Marks } from "../../../ui/timeline/board/Marks.tsx";
import { Over } from "../../../ui/timeline/board/Over.tsx";
import { useStand } from "../../../ui/timeline/board/times.ts";
import { Zoom } from "../../../ui/timeline/board/Zoom.tsx";
import { useTimeline } from "../../../ui/timeline/state.ts";
import "./page.css";

declare global {
  interface Window {
    /** What the person chose, for the tests. */
    timeline: typeof useTimeline;
  }
}
window.timeline = useTimeline;

/**
 * Where the bar with the buttons stands, as the workbench of the reference has it: the board gets the
 * height it needs, and at most so much that the code above it keeps its place.
 */
const barTop = (needs: number): number => {
  const free = window.innerHeight - 204;
  return 44 + Math.max(Math.min(200, free * 0.45), Math.min(free - needs, 394));
};

/** From the head of the wide view to its ruler. */
const RISE = 192;

function Page() {
  const wide = useTimeline((chosen) => chosen.wide);
  const needs = useStand((stand) => stand.needs?.most ?? 310);
  const bar = barTop(needs);
  useLanguage();
  return (
    <div className={names("tl", LOOK.timeline, "page")}>
      {wide ? (
        <>
          <div className="page-over">
            <Over />
          </div>
          <div className="page-wide">
            <Board rise={RISE} />
          </div>
          <div className="page-foot">
            <Zoom />
          </div>
        </>
      ) : (
        <>
          <div className="page-bar" style={{ top: bar }}>
            <Zoom />
          </div>
          <div className="page-bench" style={{ top: bar + 46 }}>
            <Board />
            <Marks />
          </div>
        </>
      )}
      <Tooltips />
      <Announcer />
    </div>
  );
}

startLook();
startData();
startTelling(announce);
startKeys(() => {});
startFocus();
listen();
void loadFonts().then(() => createRoot(document.getElementById("root")!).render(<Page />));
