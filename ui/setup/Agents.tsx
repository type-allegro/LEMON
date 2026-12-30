import { useId, useRef, useState } from "react";
import type { AgentState } from "../../shared/bridge.ts";
import {
  AgentMark,
  AGENTS,
  Button,
  Checkbox,
  Icon,
  names,
  None,
  type ButtonProps,
} from "../base/index.ts";
import { t, type Key } from "../l10n/index.ts";
import { addsOf, buttonText, canConnect } from "../settings/agents/agent.ts";
import {
  connect,
  howToInstall,
  lookAgain,
  signIn,
  useAgents,
  useConnecting,
  useLook,
} from "../settings/agents/connecting.ts";
import { leaveFor, useOpened } from "../settings/agents/opened.ts";
import { OpenedFile } from "../settings/agents/OpenedFile.tsx";
import { changeSettings, useView } from "../state/view.ts";
import { chosenOf, filesThatChange, type ByHand } from "./chosen.ts";
import { Page } from "./Page.tsx";
import { Problems } from "./Problems.tsx";

interface RowProps {
  agent: AgentState;
  on: boolean;
  /** The files are written now. */
  busy: boolean;
  onChange: (on: boolean) => void;
}

const SIGNED_IN = {
  yes: "agents.signedIn",
  no: "agents.signedOut",
  unknown: "agents.signInUnknown",
} as const satisfies Record<AgentState["signedIn"], Key>;

const signedIn = (agent: AgentState): string =>
  t(agent.version === null ? "agents.missing" : SIGNED_IN[agent.signedIn]);

/** What an agent lacks before it can be connected. */
function Missing({ agent: { agent, version }, busy }: Pick<RowProps, "agent" | "busy">) {
  const missing = version === null;
  const { text, label } = buttonText(missing ? "install" : "signIn", agent);
  return (
    <Button
      off={busy}
      aria-label={label}
      onClick={() => void (missing ? howToInstall : signIn)(agent)}
    >
      {text}
    </Button>
  );
}

function Choice({ agent, on, busy, onChange }: RowProps) {
  const { name } = AGENTS[agent.agent];
  return (
    <Checkbox
      on={on}
      off={busy || !canConnect(agent)}
      label={t("setup.agents.choose", { agent: name })}
      onChange={onChange}
    >
      <AgentMark agent={agent.agent} named />
      <b>{name}</b>
    </Checkbox>
  );
}

/** Lite: a line with room, and the files behind one press. */
function Line(props: RowProps) {
  const { agent, busy } = props;
  const [open, setOpen] = useState(false);
  const id = useId();
  const files = filesThatChange(agent);
  return (
    <li>
      <div className="setup-line">
        <Choice {...props} />
        <span>{signedIn(agent)}</span>
        {canConnect(agent) ? (
          <button
            type="button"
            className="setup-more"
            aria-label={t("agents.files.of", {
              agent: AGENTS[agent.agent].name,
              count: files.length,
            })}
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            onClick={() => setOpen(!open)}
          >
            {t("agents.files", { count: files.length })}
            <Icon name={open ? "up" : "down"} size={13} weight={2} />
          </button>
        ) : (
          <Missing agent={agent} busy={busy} />
        )}
      </div>
      {open && canConnect(agent) && (
        <dl id={id} className="setup-files">
          {files.map((file) => (
            <div key={file.path}>
              <dt>
                <code>{file.path}</code>
              </dt>
              <dd>
                {addsOf(agent.agent, file)}
                {file.inProject && <small>{t("agents.inProject")}</small>}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

const COLUMNS = ["agent", "version", "signIn", "files"] as const;

/** Pro: everything at once. */
function Row(props: RowProps) {
  const { agent, busy } = props;
  return (
    <div role="row" className="setup-row">
      <div role="cell">
        <Choice {...props} />
      </div>
      <span role="cell">{agent.version}</span>
      <span role="cell">{signedIn(agent)}</span>
      <div role="cell">
        {canConnect(agent) ? (
          filesThatChange(agent).map(({ path, inProject }) => (
            <p key={path}>
              <code>{path}</code>
              {inProject && <small>{t("agents.inProject")}</small>}
            </p>
          ))
        ) : (
          <Missing agent={agent} busy={busy} />
        )}
      </div>
    </div>
  );
}

function Rows({ rows }: { rows: readonly RowProps[] }) {
  const pro = useView((view) => view.mode === "pro");
  if (!pro)
    return (
      <ul className="setup-lines">
        {rows.map((row) => (
          <Line key={row.agent.agent} {...row} />
        ))}
      </ul>
    );
  return (
    <div role="table" className="setup-table" aria-label={t("setup.step.agents")}>
      <div role="row" className="setup-row setup-row-head">
        {COLUMNS.map((column) => (
          <span key={column} role="columnheader">
            {t(`setup.agents.column.${column}`)}
          </span>
        ))}
      </div>
      {rows.map((row) => (
        <Row key={row.agent.agent} {...row} />
      ))}
    </div>
  );
}

const PageButton = (props: ButtonProps) => <Button size="page" {...props} />;
const finish = () => changeSettings({ setup: true });

export function Agents({ onBack }: { onBack: () => void }) {
  const agents = useAgents();
  const [byHand, setByHand] = useState<ByHand>({});
  const busy = useConnecting((state) => state.doing !== null);
  /** It was begun at one file, which says so at its own button. */
  const repairing = useConnecting(({ doing }) => doing?.path !== undefined);
  const connecting = busy && !repairing;
  const looking = useConnecting((state) => state.looking);
  const failed = useConnecting((state) => state.failed.length > 0);
  const refused = useConnecting((state) => state.refused !== null);
  const file = useOpened((opened) => opened.file);
  /** All are tried again, and the buttons stay what they are until the answer. */
  const [again, setAgain] = useState(false);
  /** A file could not be written, so the person goes on without it or tries again. */
  const met = connecting ? again : failed;
  const onward = useRef<HTMLButtonElement>(null);
  useLook();
  const chosen = agents ? chosenOf(agents, byHand) : [];
  const start = async () => {
    setAgain(met);
    if (await connect(chosen)) finish();
  };
  if (file)
    return (
      <Page
        title={t("setup.agents.title")}
        arrived
        left={
          <PageButton
            kind="quiet"
            // The file has a button of this name.
            aria-label={`${t("setup.back")}: ${t("setup.mode.title")}`}
            onClick={() => leaveFor(onBack)}
          >
            {t("setup.back")}
          </PageButton>
        }
        right={
          <PageButton kind="quiet" onClick={() => leaveFor(finish)}>
            {t("setup.step.open")}
          </PageButton>
        }
      >
        <OpenedFile file={file} returns />
      </Page>
    );
  return (
    <Page
      title={t("setup.agents.title")}
      arrived
      tools={
        agents?.every(canConnect) ? undefined : (
          <Button className="setup-look" busy={looking} onClick={() => void lookAgain()}>
            {t("setup.agents.look")}
          </Button>
        )
      }
      below={<Problems agents={agents ?? []} onward={onward} />}
      left={
        <PageButton kind="quiet" off={busy} onClick={onBack}>
          {t("setup.back")}
        </PageButton>
      }
      right={
        met ? (
          <>
            <PageButton
              kind="quiet"
              busy={connecting}
              off={chosen.length === 0 || repairing}
              onClick={() => void start()}
            >
              {t(connecting ? "setup.agents.connecting" : "parts.again")}
            </PageButton>
            <PageButton ref={onward} kind="main" off={busy} onClick={finish}>
              {t("setup.step.open")}
            </PageButton>
          </>
        ) : (
          <>
            <PageButton kind="quiet" off={busy} onClick={finish}>
              {t("setup.later")}
            </PageButton>
            <PageButton
              ref={onward}
              kind="main"
              busy={connecting}
              off={chosen.length === 0 || repairing}
              onClick={() => void start()}
            >
              {t(connecting ? "setup.agents.connecting" : "setup.agents.connect")}
            </PageButton>
          </>
        )
      }
    >
      {agents ? (
        <Rows
          rows={agents.map((agent) => ({
            agent,
            busy,
            on: chosen.includes(agent.agent),
            onChange: (on) => setByHand((all) => ({ ...all, [agent.agent]: on })),
          }))}
        />
      ) : (
        !refused && (
          <div className={names("setup-lines", "setup-wait")}>
            <None>
              <i className="ui-turning" />
              {t("setup.agents.looking")}
            </None>
          </div>
        )
      )}
      {!failed && !refused && <p className="setup-note">{t("setup.agents.note")}</p>}
    </Page>
  );
}
