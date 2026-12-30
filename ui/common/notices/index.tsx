// The one line under the title bar (docs/desktop.md chapter 14): the host, its records, something the
// person asked for that was not done, a hook that has to be trusted, a new conversation in the same
// terminal, a plan that nobody started, a conversation that ended, a newer version. One at a time, the
// first of these that is true. It stands above the screens, so it is the same line in both modes.
import { useState, type MouseEvent } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { Call } from "../../../shared/app.ts";
import { HostNotice, useHostTrouble } from "../../base/HostNotice.tsx";
import { AGENTS, Button, ToldNotice } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useControl, useSend, whyNever } from "../../say/index.ts";
import { currentPlan, useData } from "../../state/data.ts";
import { closeProblem, useProblem, whyNot } from "../../state/problem.ts";
import { useHostReady, useShell } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { usePlace, Where } from "../../where/index.ts";
import { CALL } from "./commands.ts";
import { NewerNotice } from "./NewerNotice.tsx";
import { OfRecords, useRecords } from "./Records.tsx";
import { lineOf, needsTrust, TRUST_LINE } from "./which.ts";

/** The lines the person closed. They come back when something changes for their conversation. */
const useClosed = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }));
const close = (id: string) => useClosed.setState(({ ids }) => ({ ids: new Set(ids).add(id) }));
// Codex can ask again after the trust was there, as when another hook was taken out of its file.
useShell.subscribe(({ agents }) => {
  if (needsTrust(agents) || !useClosed.getState().ids.has(TRUST_LINE)) return;
  useClosed.setState(({ ids }) => ({ ids: new Set([...ids].filter((id) => id !== TRUST_LINE)) }));
});

interface LineProps {
  id: string;
  call: Call;
}

/** The pointer does not take the focus from where the person was, such as a half-written answer. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

/** `Start` says the words to the agent that made the plan, in the way it is reached. */
function Proposed({ id, call }: LineProps) {
  const { way, isReady, busy, refused, send } = useSend(call, "notice.proposed");
  const place = usePlace(call.id);
  // The line goes once the agent is at it, and comes back when its turn ended without the plan.
  const [isSent, setSent] = useState(false);
  const agent = AGENTS[call.agent].name;
  const why = () => {
    if (way === null) return whyNever(call);
    return way === "takes" && call.reach.by !== "lemon"
      ? t("notice.proposed.takes", { agent })
      : undefined;
  };
  return (
    <ToldNotice
      about={id}
      agent={call.agent}
      note={place && <Where place={place} />}
      why={refused ?? why()}
      actions={
        way !== null && (
          <Button
            off={isSent || !isReady}
            busy={busy}
            onMouseDown={keepFocus}
            onClick={() => void send(t("notice.proposed.say")).then(setSent)}
          >
            {t(isSent ? "notice.proposed.starting" : "notice.proposed.start")}
          </Button>
        )
      }
      onClose={() => close(id)}
    >
      {t("notice.proposed")}
    </ToldNotice>
  );
}

/** LEMON goes on with a conversation that ended. */
function Ended({ id, call }: LineProps) {
  const { deeds, off, doing, refused, press } = useControl(call);
  const goesOn = deeds.includes("goOn");
  const place = usePlace(call.id);
  return (
    <ToldNotice
      about={id}
      agent={call.agent}
      note={place && <Where place={place} />}
      why={refused ?? (goesOn ? undefined : whyNever(call))}
      actions={
        goesOn && (
          <Button
            icon="play"
            off={off && doing === null}
            busy={doing !== null}
            onMouseDown={keepFocus}
            onClick={() => void press("goOn")}
          >
            {t("say.goOn")}
          </Button>
        )
      }
      onClose={() => close(id)}
    >
      {t("notice.ended", { agent: AGENTS[call.agent].name })}
    </ToldNotice>
  );
}

function OfConversations({ cards }: { cards: boolean }) {
  const agents = useShell((shell) => shell.agents);
  const project = useView((view) => view.project);
  const closed = useClosed(({ ids }) => ids);
  // A step or a request changes nothing here, so it draws nothing here.
  const line = useData(
    useShallow((data) => {
      const { calls, requests } = data;
      const plan = currentPlan(data, project);
      const joins = data.projects.find(({ id }) => id === project)?.joins;
      return lineOf({ agents, calls, requests, project, plan, joins, closed, cards });
    }),
  );
  if (!line) return <NewerNotice closed={closed} onClose={close} />;
  if (line.kind === "trust")
    return (
      <ToldNotice
        about={line.id}
        agent="codex"
        why={t("notice.trust.do")}
        onClose={() => close(line.id)}
      >
        {t("notice.trust")}
      </ToldNotice>
    );
  const { id, call } = line;
  if (line.kind === "cleared")
    return (
      <ToldNotice
        about={id}
        agent={call.agent}
        // The words of the call are typed there: no button copies them (docs/inside.md section 1).
        why={t("notice.cleared.do", { command: CALL[call.agent] })}
        onClose={() => close(id)}
      >
        {t("notice.cleared", { agent: AGENTS[call.agent].name })}
      </ToldNotice>
    );
  const Line = line.kind === "proposed" ? Proposed : Ended;
  return <Line key={id} id={id} call={call} />;
}

/**
 * `screen` is the canvas or the timeline when one of them is below. Both have a card for a conversation
 * that ended with a step open, and the canvas says in every view of its own since when the host is
 * away, with the way to start it again (docs/canvas-timeline.md section 8). The line says neither twice.
 */
export function Notices({ screen }: { screen?: "canvas" | "timeline" }) {
  const trouble = useHostTrouble();
  const ready = useHostReady();
  const records = useRecords();
  const starting = useShell((shell) => shell.host.state === "starting");
  const setup = useShell((shell) => shell.settings?.setup === false);
  const problem = useProblem((said) => said.problem);
  // What the canvas shows is of the moment the host left: at the start there is nothing to show yet.
  const stood = useShell((shell) => shell.host.state === "away");
  const shown = useData((data) => data.state === "ready");
  if (ready && records) return <OfRecords records={records} />;
  // The setup asks nothing of the host and is about no conversation. It is only told what is broken.
  if (setup && (starting || !trouble)) return null;
  if (trouble) return screen === "canvas" && stood && shown ? null : <HostNotice />;
  if (problem === null) return <OfConversations cards={screen !== undefined} />;
  return (
    <ToldNotice about={problem.message} icon="warn" onClose={closeProblem}>
      {whyNot(problem)}
    </ToldNotice>
  );
}
