// What the bar below the views of a step and of the end says: whom the window follows
// (docs/canvas-timeline.md section 12), that nobody heard of the host since it went away, or which
// earlier moment is looked at, with the way back to now.
import { Cut } from "../../base/Tooltip.tsx";
import { AgentMark, agentName, clockTime, KitButton, KitIcon } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";
import { LimitMark, standingOf } from "../../say/index.ts";
import { followedOf } from "../../scene/followed.ts";
import { useData } from "../../state/data.ts";
import { useHostReady } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { isAway, usePlace, Where } from "../../where/index.ts";
import { useTimeline } from "../state.ts";
import "./following.css";

const Says = ({ children }: { children: string }) => (
  <b className="tl-following">
    <Cut>{children}</Cut>
  </b>
);

export function Following() {
  useLanguage();
  const at = useTimeline((chosen) => chosen.at);
  const project = useView((view) => view.project);
  const call = useData((data) => followedOf(data.calls.filter((call) => call.project === project)));
  const place = usePlace(call?.id ?? null);
  const ready = useHostReady();
  if (at !== null)
    return (
      <>
        <Says>{t("time.page.rewound", { time: clockTime(at) })}</Says>
        <KitButton
          small
          kind="dark"
          onClick={() => useTimeline.getState().set({ at: null, playing: false })}
        >
          {t("time.page.now")}
        </KitButton>
      </>
    );
  if (!ready)
    return (
      <>
        <KitIcon name="unplug" size={16} />
        <Says>{t("time.page.silent", { time: clockTime(currentMoment()) })}</Says>
      </>
    );
  if (!call) return <Says>{t("time.page.nobody")}</Says>;
  const agent = agentName(call.agent, true);
  return (
    <>
      <AgentMark agent={call.agent} named className={isAway(place) ? "where-off" : undefined} />
      <Says>
        {call.ended
          ? t("time.page.ended", { agent, time: clockTime(call.ended.at) })
          : t("time.page.following", { agent })}
      </Says>
      <Where place={place} />
      {standingOf(call) === "limit" && <LimitMark />}
    </>
  );
}

/** A view that has nothing to draw says so in its middle, with what is known of it below. */
export const Gone = ({ children, about }: { children: string; about?: string | undefined }) => (
  <main className="tl-gone">
    <h2>{children}</h2>
    {about && <p>{about}</p>}
  </main>
);
