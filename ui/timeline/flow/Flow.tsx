// The tab of the flow of the code: the map of the code (docs/desktop.md section 12.3). The host
// measures no run, so the times of functions the reference draws here are not known
// (docs/canvas-timeline.md section 9).
import { useEffect } from "react";
import { startChanges, startCode, startRecorded } from "../../pro/data/index.ts";
import MapView from "../../pro/map/index.tsx";
import { showAt } from "../../pro/state.ts";
import { useTimeline } from "../state.ts";
import "./flow.css";

/** What the map reads while it is on screen. */
function startAll(): () => void {
  const stops = [startRecorded(), startCode(), startChanges()];
  return () => stops.forEach((stop) => stop());
}

export function Flow() {
  const at = useTimeline((chosen) => chosen.at);
  useEffect(startAll, []);
  // The map shows the moment the timeline looks at, and gives it back when it leaves.
  useEffect(() => {
    showAt(at);
    return () => showAt(null);
  }, [at]);
  return (
    <div className="tl-flow">
      <MapView />
    </div>
  );
}
