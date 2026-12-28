import { useEffect, useId, useRef, useState } from "react";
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
import { changeSettings, useView } from "../state/view.ts";
import { chosenOf, filesThatChange, type ByHand } from "./chosen.ts";
import { Page } from "./Page.tsx";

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

/** What the last press could not do: each file with its reason, the others stay connected. */
function Problems({ connected }: { connected: boolean }) {
  const failed = useConnecting((state) => state.failed);
  const refused = useConnecting((state) => state.refused);
  const box = useRef<HTMLDivElement>(null);
  // A small window scrolls as a whole: what went wrong must not stand below its end.
  useEffect(() => {
    if (refused || failed.length > 0) box.current?.scrollIntoView({ block: "nearest" });
  }, [failed, refused]);
  return (
    <div ref={box} role="alert" className="setup-problems">
      {refused && <p>{refused.message}</p>}
      {failed.length > 0 && (
        <>
          <p>
            <b>{t("setup.agents.failed", { count: failed.length })}</b>{" "}
            {connected && t("setup.agents.others")}
          </p>
          <ul>
            {failed.map(({ agent, path, reason }) => (
              <li key={`${agent} ${path}`}>
                <AgentMark agent={agent} />
                <code>{path}</code>
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const PageButton = (props: ButtonProps) => <Button size="page" {...props} />;
const finish = () => changeSettings({ setup: true });

export function Agents({ onBack }: { onBack: () => void }) {
  const agents = useAgents();
  const [byHand, setByHand] = useState<ByHand>({});
  const busy = useConnecting((state) => state.doing !== null);
  const looking = useConnecting((state) => state.looking);
  const failed = useConnecting((state) => state.failed.length > 0);
  const refused = useConnecting((state) => state.refused !== null);
  /** A file could not be written, so the person goes on without it or tries again. */
  const [met, setMet] = useState(false);
  useLook();
  const chosen = agents ? chosenOf(agents, byHand) : [];
  const start = async () => {
    if (await connect(chosen)) return finish();
    setMet(useConnecting.getState().failed.length > 0);
  };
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
      below={<Problems connected={agents?.some(({ connected }) => connected !== "no") ?? false} />}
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
              busy={busy}
              off={chosen.length === 0}
              onClick={() => void start()}
            >
              {t(busy ? "setup.agents.connecting" : "parts.again")}
            </PageButton>
            <PageButton kind="main" off={busy} onClick={finish}>
              {t("setup.step.open")}
            </PageButton>
          </>
        ) : (
          <>
            <PageButton kind="quiet" off={busy} onClick={finish}>
              {t("setup.later")}
            </PageButton>
            <PageButton
              kind="main"
              busy={busy}
              off={chosen.length === 0}
              onClick={() => void start()}
            >
              {t(busy ? "setup.agents.connecting" : "setup.agents.connect")}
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
