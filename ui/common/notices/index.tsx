// The one line under the title bar (docs/desktop.md chapter 14): the host, its records, something the
// person asked for that was not done, a hook that has to be trusted, a new conversation in the same
// terminal, a plan that nobody started, a conversation that ended. One at a time, the first of these that
// is true. It stands above the screens, so it is the same line in both modes.
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { HostNotice, useHostTrouble } from "../../base/HostNotice.tsx";
import { AGENTS, ToldNotice } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { currentPlan, useData } from "../../state/data.ts";
import { closeProblem, useProblem, whyNot } from "../../state/problem.ts";
import { useHostReady, useShell } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { CopyCommand } from "./CopyCommand.tsx";
import { CALL, TRUST } from "./commands.ts";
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

function OfConversations() {
  const agents = useShell((shell) => shell.agents);
  const project = useView((view) => view.project);
  const closed = useClosed(({ ids }) => ids);
  // A step or a request changes nothing here, so it draws nothing here.
  const line = useData(
    useShallow((data) => {
      const { calls, requests } = data;
      return lineOf({ agents, calls, requests, project, plan: currentPlan(data, project), closed });
    }),
  );
  if (!line) return null;
  if (line.kind === "trust")
    return (
      <ToldNotice
        about={line.id}
        agent="codex"
        note={t("notice.trust.do")}
        actions={<CopyCommand text={TRUST} />}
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
        note={t("notice.cleared.do")}
        actions={<CopyCommand text={CALL[call.agent]} />}
        onClose={() => close(id)}
      >
        {t("notice.cleared", { agent: AGENTS[call.agent].name })}
      </ToldNotice>
    );
  if (line.kind === "proposed")
    return (
      <ToldNotice
        about={id}
        agent={call.agent}
        why={t("notice.proposed.do", { agent: AGENTS[call.agent].name })}
        actions={<CopyCommand text={t("notice.proposed.say")} />}
        onClose={() => close(id)}
      >
        {t("notice.proposed")}
      </ToldNotice>
    );
  return (
    <ToldNotice
      about={id}
      agent={call.agent}
      note={call.resume && t("notice.ended.do")}
      actions={call.resume && <CopyCommand text={call.resume} />}
      onClose={() => close(id)}
    >
      {t("notice.ended", { agent: AGENTS[call.agent].name })}
    </ToldNotice>
  );
}

export function Notices() {
  const trouble = useHostTrouble();
  const ready = useHostReady();
  const records = useRecords();
  const starting = useShell((shell) => shell.host.state === "starting");
  const setup = useShell((shell) => shell.settings?.setup === false);
  const problem = useProblem((said) => said.problem);
  if (ready && records) return <OfRecords records={records} />;
  // The setup asks nothing of the host and is about no conversation. It is only told what is broken.
  if (setup && (starting || !trouble)) return null;
  if (trouble) return <HostNotice />;
  if (problem === null) return <OfConversations />;
  return (
    <ToldNotice about={problem.message} icon="warn" onClose={closeProblem}>
      {whyNot(problem)}
    </ToldNotice>
  );
}
