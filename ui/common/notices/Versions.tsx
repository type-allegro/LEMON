// This window and the background program do not fit (docs/desktop.md sections 3.3 and 14.3). The card
// stands in the place of the content of both modes: what was on the screen belongs to another version.
import { useEffect, useState } from "react";
import type { ActionResult, HostState } from "../../../shared/bridge.ts";
import { act, type Problem } from "../../bridge.ts";
import { StartAgain } from "../../base/HostNotice.tsx";
import { Button, Dialog, NAME, useTold } from "../../base/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { useAbout } from "../../settings/about/about.ts";
import { useData } from "../../state/data.ts";
import { sayProblem, whyNot } from "../../state/problem.ts";
import { useShell, type Shell } from "../../state/shell.ts";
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

/** One that was asked to end and stays: it is not at work any more, and can be ended from here. */
const isLeft = (misfit: Misfit | null): boolean => misfit?.why?.code === "versions.older.stays";

/** What ends with it, as far as it is known (docs/desktop.md section 14.3). */
const lossOf = (running: number | null): string =>
  running === null
    ? t("repair.end.unknown")
    : running === 0
      ? t("repair.end.none")
      : t("repair.end.running", { count: running });

function Question({ older, onClose }: { older: ActionResult<"olderHost">; onClose: () => void }) {
  const [isEnding, setEnding] = useState(false);
  const [refused, setRefused] = useState<Problem | null>(null);
  const end = async () => {
    setEnding(true);
    const reply = await act({ do: "endHost" });
    if (!reply.ok && isLeft(misfitOf(useShell.getState()))) {
      setEnding(false);
      return setRefused(reply.error);
    }
    // The window goes on with its own host, and this card is gone.
    if (!reply.ok) sayProblem(reply.error);
    onClose();
  };
  const process = String(older.process);
  return (
    <Dialog
      open
      question
      start="[data-start]"
      onClose={onClose}
      title={t("repair.end.title")}
      footer={
        <>
          <Button data-start="" off={isEnding} onClick={onClose}>
            {t("settings.data.keep")}
          </Button>
          <Button kind="danger" busy={isEnding} onClick={() => void end()}>
            {t("repair.end")}
          </Button>
        </>
      }
    >
      <p>
        {t("repair.end.process", {
          name: [NAME, older.version].filter(Boolean).join(" "),
          process,
        })}
      </p>
      <p>{lossOf(older.running)}</p>
      {refused && (
        <p role="alert" className="versions-refusal">
          {whyNot(refused)}
        </p>
      )}
    </Dialog>
  );
}

/** `End it` asks once. The question names the process and what is lost with it. */
function EndIt() {
  const [older, setOlder] = useState<ActionResult<"olderHost"> | null>(null);
  const [isLooking, setLooking] = useState(false);
  const [refused, setRefused] = useState<Problem | null>(null);
  const look = async () => {
    setLooking(true);
    setRefused(null);
    const reply = await act({ do: "olderHost" });
    setLooking(false);
    if (reply.ok) setOlder(reply.result);
    else setRefused(reply.error);
  };
  return (
    <>
      <Button kind="danger" busy={isLooking} onClick={() => void look()}>
        {t("repair.end")}
      </Button>
      <div role="alert" className="versions-refusal">
        {refused && whyNot(refused)}
      </div>
      {older && <Question older={older} onClose={() => setOlder(null)} />}
    </>
  );
}

export function Versions({ host }: { host: Misfit }) {
  const lite = useView((view) => view.mode === "lite");
  const about = useAbout();
  const text = TEXT[host.reason];
  const title = t(isLeft(host) ? "versions.older.left" : text.title);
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
        {host.reason === "olderHost" && (
          <div className="versions-buttons">
            <StartAgain />
            {isLeft(host) && <EndIt />}
          </div>
        )}
      </section>
    </div>
  );
}
