// The host notice of every LEMON page (docs/extension.md sections 6.10 and 23): while this
// computer's LEMON host does not answer (the rule of the status bar item `LEMON: host not
// running`), the page says so at its top with Start LEMON host and Show log, and when it last
// answered. A page that has state keeps it under the notice, as not current, with its live controls
// off; a page with nothing to show shows the notice alone (`alone`), never its empty or first-run
// state: then it is that page's empty state, in the middle of the page (icon, title, what happened,
// why the page is empty, and the two buttons), not a band at the top over an empty window. Its
// buttons come first in the tab order: the notice is the first thing of the page.
import { useId } from "react";
import type { FromWebview, HostReach } from "../src/shared/messages";
import { timeOfDay } from "../src/shared/time";
import { currentLanguage, t } from "./l10n";
import "./HostNotice.css";

/** True while this computer's host does not answer or is being started. */
export function hostDown(reach: HostReach | null | undefined): boolean {
  return !!reach && reach.state !== "reachable";
}

/** `Last reached at 2:02 PM.`, with the date when it was not today. */
export function lastReachedText(reach: HostReach, now: number): string {
  if (reach.lastReached === null) return t("common.host.neverReached");
  const today = new Date(reach.lastReached).toDateString() === new Date(now).toDateString();
  const time = timeOfDay(reach.lastReached, currentLanguage(), { date: !today });
  return t("common.host.lastReached", { time });
}

export function HostNotice({
  reach,
  now,
  post,
  alone = false,
}: {
  reach: HostReach | null | undefined;
  now: number;
  post: (message: FromWebview) => void;
  /** The page has nothing to show: the notice stands in its place. */
  alone?: boolean;
}) {
  const heading = useId();
  if (!reach || !hostDown(reach)) return null;
  const starting = reach.state === "starting";
  return (
    <section
      className={alone ? "host-notice host-notice-alone" : "host-notice"}
      role="status"
      aria-labelledby={heading}
      data-host-notice={reach.state}
    >
      <span
        className={`host-notice-icon codicon ${starting ? "codicon-loading codicon-modifier-spin" : "codicon-debug-disconnect"}`}
        aria-hidden="true"
      />
      <div className="host-notice-text">
        <h2 id={heading}>{t(starting ? "common.host.starting" : "common.host.notRunning")}</h2>
        {alone ? (
          // Centred lines read one sentence each: when it was last reached, then why the page waits.
          <>
            <p>{lastReachedText(reach, now)}</p>
            <p>{t("common.host.alone")}</p>
          </>
        ) : (
          <p>
            {lastReachedText(reach, now)} {t("common.host.stale")}
          </p>
        )}
        {reach.failure && !starting && (
          <p className="host-notice-failure">
            {t("common.host.failed")} <code>{reach.failure}</code>
          </p>
        )}
      </div>
      <div className="host-notice-actions">
        <button
          type="button"
          className="primary session-primary"
          disabled={starting}
          onClick={() => post({ type: "startHost" })}
        >
          <span className="codicon codicon-play" aria-hidden="true" />
          {t("common.host.start")}
        </button>
        <button type="button" className="secondary" onClick={() => post({ type: "showLog" })}>
          <span className="codicon codicon-output" aria-hidden="true" />
          {t("common.host.showLog")}
        </button>
      </div>
    </section>
  );
}
