// This window and the background program do not fit (docs/desktop.md sections 3.3 and 14.3). The card
// stands in the place of the content of both modes: what was on the screen belongs to another version.
import { useEffect } from "react";
import type { HostState } from "../../../shared/bridge.ts";
import { StartAgain } from "../../base/HostNotice.tsx";
import { useTold } from "../../base/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { useAbout } from "../../settings/about/about.ts";
import { useData } from "../../state/data.ts";
import type { Shell } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import "./Versions.css";

export type Misfit = Extract<HostState, { state: "failed" }> & {
  reason: "newerHost" | "olderHost";
};

export const misfitOf = ({ host }: Shell): Misfit | null =>
  host.state === "failed" && (host.reason === "newerHost" || host.reason === "olderHost")
    ? (host as Misfit)
    : null;

const TEXT = {
  newerHost: {
    title: "versions.newer",
    other: "versions.installed",
    why: "versions.newer.why",
  },
  olderHost: { title: "versions.older", other: "versions.running", why: "versions.older.why" },
} as const;

export function Versions({ host }: { host: Misfit }) {
  const lite = useView((view) => view.mode === "lite");
  const about = useAbout();
  const text = TEXT[host.reason];
  // One that was asked to end is not at work any more.
  const title = t(host.why?.code === "versions.older.stays" ? "versions.older.left" : text.title);
  useTold(host.reason, title);
  useEffect(() => {
    // The host of this version loads everything again when it comes.
    useData.setState(useData.getInitialState(), true);
  }, []);
  const rows = [
    { name: t("versions.window"), version: about.about?.version },
    ...(host.version ? [{ name: t(text.other), version: host.version }] : []),
  ];
  return (
    <div className="versions">
      {lite && (
        <svg className="versions-road" width="60" height="123" aria-hidden="true">
          <path d="M40 0V117Q40 122 45 122H60" />
        </svg>
      )}
      <section
        className="versions-card"
        data-region=""
        tabIndex={-1}
        aria-labelledby="versions-title"
      >
        <h1 id="versions-title">{title}</h1>
        <dl>
          {rows.map(({ name, version }) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>
                <code>{version}</code>
              </dd>
            </div>
          ))}
        </dl>
        <p>{host.why ? tc(host.why) : t(text.why)}</p>
        {host.reason === "olderHost" && <StartAgain />}
      </section>
    </div>
  );
}
