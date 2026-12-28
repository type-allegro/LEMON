// The timeline and the list of events (docs/desktop.md sections 12.5 and 14.6): the bar with the two
// tabs, the clock and the scale, and what the chosen tab shows below it.
import type { KeyboardEvent } from "react";
import { ShowLoaded, TabPanel } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { readAgain, useRecorded } from "../data/index.ts";
import { usePro } from "../state.ts";
import { Bar } from "./Bar.tsx";
import { Events } from "./Events.tsx";
import { timelineKeys } from "./keys.ts";
import { usePlay } from "./play.ts";
import { Tracks } from "./Tracks.tsx";
import "./Timeline.css";

/** In the list Home and End are those of the time as well, before the list takes them for its rows. */
const listKeys = (event: KeyboardEvent) => {
  if (event.key !== "Home" && event.key !== "End") return;
  timelineKeys(event);
  event.stopPropagation();
};

export default function Timeline() {
  const bottom = usePro((pro) => pro.bottom);
  // Without a project there is nothing to wait for.
  const state = useRecorded(({ project, state: own }) => (project === null ? "ready" : own));
  const problem = useRecorded((recorded) => recorded.problem);
  const asking = useRecorded((recorded) => recorded.reading);
  usePlay();
  return (
    <div className="timeline">
      <Bar />
      <TabPanel name="timeline" id={bottom}>
        <div
          className="timeline-content"
          onKeyDown={timelineKeys}
          onKeyDownCapture={bottom === "events" ? listKeys : undefined}
        >
          <ShowLoaded
            of={{ state, problem, asking, data: true, again: readAgain }}
            empty={t("timeline.empty")}
          >
            {() => (bottom === "events" ? <Events /> : <Tracks />)}
          </ShowLoaded>
        </div>
      </TabPanel>
    </div>
  );
}
