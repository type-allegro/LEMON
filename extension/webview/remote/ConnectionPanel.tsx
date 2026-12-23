// The parts of a desktop session (docs/extension.md sections 15.4 and 15.5, remote-connected-*.png
// and remote-reconnecting-*.png): the `CONNECTION` region, the banner of a lost link with
// `Retry now`, the markers of the timeline where the link was lost and where it came back, and the
// note of a write that was sent as the link dropped. Every word comes from the remote catalog.
import { useId } from "react";
import type { FromWebview, HostView, SessionWindowState } from "../../src/shared/messages";
import { keyLabel, t } from "../l10n";
import { keep } from "../words";
import {
  bannerText,
  clockText,
  clockTime,
  duration,
  eventsText,
  linkDown,
  reconciledText,
  stateText,
  uncertainShort,
  uncertainText,
} from "./presentation";
import "./remote.css";

type Uncertain = NonNullable<NonNullable<SessionWindowState["selected"]>["uncertain"]>;
type Send = (message: FromWebview) => void;

function Icon({ name, spin }: { name: string; spin?: boolean }) {
  return (
    <span
      className={`codicon codicon-${name}${spin ? " codicon-modifier-spin" : ""}`}
      aria-hidden="true"
    />
  );
}

/** The icon of the `State` line and of the `DESKTOP` heading. */
export function stateIcon(host: HostView): { name: string; spin: boolean } {
  switch (host.state) {
    case "connected":
      return { name: "pass-filled", spin: false };
    case "connecting":
    case "lost":
      return { name: "sync", spin: true };
    case "refused":
      return { name: "error", spin: false };
    case "incompatible":
      return { name: "warning", spin: false };
    default:
      return { name: "debug-disconnect", spin: false };
  }
}

function RetryButton({ host, send }: { host: HostView; send: Send }) {
  const key = keyLabel("retry");
  return (
    <button
      type="button"
      className="rm-retry"
      onClick={() => send({ type: "retryLink", host: host.id })}
    >
      {t("remote.retryNow")}
      {key && <kbd>{key}</kbd>}
    </button>
  );
}

/**
 * `CONNECTION`: Host, State, Events and Clock of desktop, then the write sent as the link dropped
 * while LEMON checks it. What desktop did with it is a sentence of the timeline's `Back at …`
 * marker, where the return is told, not a line without a label under `Clock` (N5-P2-16).
 * `Retry now` is on the banner above the session only, so it is not twice on screen (N-P2-13).
 */
export function ConnectionPanel({
  host,
  now,
  uncertain,
}: {
  host: HostView;
  now: number;
  uncertain?: Uncertain | null;
}) {
  const id = useId();
  const icon = stateIcon(host);
  return (
    <section className="session-region rm-connection" aria-labelledby={id}>
      <div className="session-region-heading">
        <h2 id={id}>{t("remote.connection")}</h2>
      </div>
      <dl className="rm-rows">
        <div>
          <dt>{t("remote.row.host")}</dt>
          <dd>
            {host.fingerprint
              ? t("remote.hostValue", { label: host.label, fingerprint: host.fingerprint })
              : host.label}
          </dd>
        </div>
        <div>
          <dt>{t("remote.row.state")}</dt>
          <dd className={`rm-state rm-state-${host.state}`} role="status">
            <Icon name={icon.name} spin={icon.spin} />
            <span>{keep(stateText(host, now))}</span>
          </dd>
        </div>
        <div>
          <dt>{t("remote.row.events")}</dt>
          <dd>{keep(eventsText(host))}</dd>
        </div>
        <div>
          <dt>{t("remote.row.clock")}</dt>
          <dd>{keep(clockText(host))}</dd>
        </div>
      </dl>
      {/* The short line; the card under the session keeps the whole sentence (N3-P2-10). */}
      {uncertain && (
        <p className="rm-note rm-uncertain-short" title={uncertainText(uncertain)}>
          <Icon name="history" />
          <span>{keep(uncertainShort(uncertain))}</span>
        </p>
      )}
    </section>
  );
}

/**
 * The banner above the session while desktop does not answer: `Lost desktop at 15:31:07. Retrying
 * in 4 s, attempt 3.` with `Retry now`, and what is off until desktop is back. A refused or
 * incompatible link says why instead.
 */
export function LinkBanner({ host, send }: { host: HostView; send: Send }) {
  if (!linkDown(host)) return null;
  const refused = host.state === "refused" || host.state === "incompatible";
  const lost = host.lostAt !== null && !refused;
  return (
    <div className={`rm-banner rm-banner-${host.state}`} role="status">
      <Icon
        name={refused ? stateIcon(host).name : "sync"}
        spin={!refused && host.state !== "idle"}
      />
      <div className="rm-banner-text">
        <p className="rm-banner-title">
          {lost
            ? keep(bannerText(host))
            : refused
              ? t(`remote.banner.${host.state}`)
              : host.state === "connecting"
                ? stateText(host, 0)
                : t("remote.banner.idle")}
        </p>
        <p>{t("remote.banner.detail")}</p>
      </div>
      {refused ? (
        <button
          type="button"
          className="rm-retry"
          onClick={() => send({ type: "command", command: "lemon.pairDesktop" })}
        >
          {t("remote.pairAgain")}
        </button>
      ) : (
        <RetryButton host={host} send={send} />
      )}
    </div>
  );
}

/**
 * A row of the timeline: `Connection to desktop lost at 15:31:07. Events after this arrive when
 * it is back.` after the newest row, or `Back at 15:29:40 after 2 min away. 23 events you missed
 * were loaded; none were lost.` before the first event that arrived after the return, with what
 * desktop did with a write sent as the link dropped (`Your answer sent before the drop was applied
 * on desktop.`, N5-P2-16).
 */
export function LinkMarker({ host, kind }: { host: HostView; kind: "lost" | "back" }) {
  if (kind === "lost") {
    if (host.lostAt === null || !linkDown(host)) return null;
    return (
      <li className="rm-marker rm-marker-lost" role="status" data-link-marker="lost">
        <Icon name="debug-disconnect" />
        <span>{keep(t("remote.marker.lost", { time: clockTime(host.lostAt) }))}</span>
      </li>
    );
  }
  const back = host.back;
  if (!back) return null;
  return (
    <li className="rm-marker rm-marker-back" data-link-marker="back">
      <Icon name="plug" />
      <span>
        <span>
          {keep(
            t("remote.marker.back", {
              time: clockTime(back.at),
              away: duration(back.awayMs),
              count: back.missed,
            }),
          )}
        </span>
        {host.reconciled && (
          <span
            className={`rm-reconciled rm-reconciled-${host.reconciled.outcome}`}
            data-reconciled={host.reconciled.outcome}
            role="status"
          >
            {` ${reconciledText(host.reconciled)}`}
          </span>
        )}
      </span>
    </li>
  );
}

/** Under the disabled Approve and Deny: `Your Approve at 15:31:05 was sent before …`. */
export function UncertainNote({ uncertain }: { uncertain: Uncertain }) {
  return (
    <p className="ap-note rm-uncertain">
      <Icon name="history" />
      <span>{keep(uncertainText(uncertain))}</span>
    </p>
  );
}
