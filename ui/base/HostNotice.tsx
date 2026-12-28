// The line at the top of the window when its host is not there (docs/desktop.md sections 14.1, 14.3).
// Versions that do not fit have a card in the place of the content (ui/common/notices/Versions.tsx),
// and no line beside it.
import { useEffect, useState } from "react";
import type { HostState } from "../../shared/bridge.ts";
import { act } from "../bridge.ts";
import { t, tc } from "../l10n/index.ts";
import { loadAgain, useData } from "../state/data.ts";
import { useDecisions } from "../state/decide.ts";
import { whyNot } from "../state/problem.ts";
import { hostReady, useShell } from "../state/shell.ts";
import { Button } from "./Button.tsx";
import { ToldNotice } from "./Notice.tsx";
import { FORGET } from "./ProjectMenu.tsx";

/** After this long the person is told that it stopped, and can start it. */
export const STOPPED_AFTER_MS = 5000;

export const StartAgain = () => (
  <Button onClick={() => void act({ do: "start" })}>{t("app.host.start")}</Button>
);

function Away() {
  /** What is on the screen is from this moment. */
  const [since] = useState(() => Date.now());
  const [long, setLong] = useState(false);
  const shown = useData((data) => data.state === "ready");
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), STOPPED_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return long ? (
    <ToldNotice
      about="stopped"
      icon="warn"
      note={shown && t("notice.stoodAt", { at: since })}
      actions={<StartAgain />}
    >
      {t("app.host.stopped")}
    </ToldNotice>
  ) : (
    <ToldNotice about="away" icon="refresh">
      {t("app.host.away")}
    </ToldNotice>
  );
}

function OfHost({ host }: { host: Exclude<HostState, { state: "ready" }> }) {
  if (host.state === "away") return <Away />;
  if (host.state === "starting")
    return (
      <ToldNotice about="starting" turning>
        {t("app.host.starting")}
      </ToldNotice>
    );
  return <Failed host={host} />;
}

/** Why it does not start is said in its own words after ours, when it can say it. */
function Failed({ host }: { host: Extract<HostState, { state: "failed" }> }) {
  if (host.reason === "newerHost" || host.reason === "olderHost") return null;
  const why = host.why ? tc(host.why) : undefined;
  // It did answer when it can say why.
  return (
    <ToldNotice about={host.reason} icon="warn" why={why} actions={<StartAgain />}>
      {t(why ? "app.host.ended" : `app.host.${host.reason}`)}
    </ToldNotice>
  );
}

const hide = () => useDecisions.setState(({ [FORGET]: _gone, ...others }) => others, true);

/** A refusal that has no card of its own, in the host's words. */
function Refused() {
  const refused = useDecisions((all) => all[FORGET]);
  const problem = useData((data) => data.problem);
  if (refused?.problem)
    return (
      <ToldNotice about={refused.problem.message} icon="warn" onClose={hide}>
        {whyNot(refused.problem)}
      </ToldNotice>
    );
  if (problem)
    return (
      <ToldNotice
        about={problem.message}
        icon="warn"
        actions={<Button onClick={loadAgain}>{t("parts.again")}</Button>}
      >
        {whyNot(problem)}
      </ToldNotice>
    );
  return null;
}

/** Whether the host is not there or refused something: then no other line stands in its place. */
export function useHostTrouble(): boolean {
  const away = useShell((shell) => !hostReady(shell));
  const refused = useDecisions((all) => all[FORGET]?.state === "refused");
  const problem = useData((data) => data.problem !== null);
  return away || refused || problem;
}

export function HostNotice() {
  const host = useShell((shell) => shell.host);
  return host.state === "ready" ? <Refused /> : <OfHost host={host} />;
}
