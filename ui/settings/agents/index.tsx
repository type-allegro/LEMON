import { memo, useId, useRef, useState } from "react";
import type { AgentFile, AgentState } from "../../../shared/bridge.ts";
import type { Tool } from "../../../shared/journal.ts";
import { AgentMark, AGENTS, announce, Button, Icon, None } from "../../base/index.ts";
import { CopyCommand } from "../../common/notices/CopyCommand.tsx";
import { TRUST } from "../../common/notices/commands.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useShell } from "../../state/shell.ts";
import {
  addsOf,
  buttonsOf,
  buttonText,
  canConnect,
  filesOf,
  newFolders,
  problemsOf,
  stateOf,
  type AgentButton,
} from "./agent.ts";
import {
  connect,
  disconnect,
  howToInstall,
  signIn,
  useAgents,
  useConnecting,
  useLook,
} from "./connecting.ts";
import { Refusal } from "../Setting.tsx";

const PRESS: Record<AgentButton, (agent: Tool) => Promise<unknown>> = {
  install: howToInstall,
  signIn,
  connect: (agent) => connect([agent]),
  disconnect: (agent) => disconnect([agent]),
};

const say = (agent: Tool) => {
  const now = useShell.getState().agents?.find((one) => one.agent === agent);
  if (now) announce(`${AGENTS[agent].name}: ${stateOf(now)}`, `agent:${agent}`);
};

function Buttons({ agent }: { agent: AgentState }) {
  const doing = useConnecting((state) => state.doing);
  const box = useRef<HTMLSpanElement>(null);
  const press = async (button: AgentButton) => {
    await PRESS[button](agent.agent);
    if (button === "install" || button === "signIn") return;
    say(agent.agent);
    // The button that was pressed may be gone, and the dialog has the focus. It goes to the one that
    // stands there now: Connect takes back what Disconnect did.
    if (document.activeElement?.contains(box.current))
      box.current?.querySelector("button")?.focus();
  };
  return (
    <span ref={box} className="settings-buttons">
      {buttonsOf(agent).map((button) => {
        const { text, label } = buttonText(button, agent.agent);
        const mine = doing?.what === button && doing.agents.includes(agent.agent);
        return (
          <Button
            key={button}
            aria-label={label}
            busy={mine}
            off={doing !== null && !mine}
            onClick={() => void press(button)}
          >
            {text}
          </Button>
        );
      })}
    </span>
  );
}

/** What stands in the file, or why nothing of LEMON does. */
function inFile(agent: AgentState, file: AgentFile): string {
  if (file.state === "older") return t("agents.file.older");
  if (file.state === "kept") return t("agents.file.kept");
  const adds = addsOf(agent.agent, file);
  return file.state === "absent" && agent.connected !== "no"
    ? `${adds} (${t("agents.notConnected")})`
    : adds;
}

function Files({ agent }: { agent: AgentState }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const files = filesOf(agent);
  if (files.length === 0 || !(canConnect(agent) || agent.connected !== "no")) return null;
  return (
    <>
      <button
        type="button"
        className="settings-fold"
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
      {open && (
        <dl id={id}>
          {files.map((file) => (
            <div key={file.path}>
              <dt>
                <code>{file.path}</code>
              </dt>
              <dd>{inFile(agent, file)}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

const Agent = memo(function Agent({ agent }: { agent: AgentState }) {
  useLanguage();
  const failed = useConnecting((state) => state.failed);
  const refused = useConnecting(({ refused: last }) =>
    last?.agents.includes(agent.agent) ? last.message : null,
  );
  const { name } = AGENTS[agent.agent];
  const untrusted = agent.connected !== "no" && agent.trust === "needed";
  return (
    <section className="settings-agent" aria-label={name}>
      <header>
        <AgentMark agent={agent.agent} size={18} named />
        <b>{name}</b>
        <span>{stateOf(agent)}</span>
        <Buttons agent={agent} />
      </header>
      {untrusted && agent.agent === "codex" && (
        <p>
          <Icon name="warn" size={13} />
          <span>{t("settings.agents.trust")}</span>
          <CopyCommand text={TRUST} />
        </p>
      )}
      {untrusted && agent.agent === "cursor" && (
        <p>
          <Icon name="warn" size={13} />
          <span>{t("settings.agents.reload")}</span>
        </p>
      )}
      {agent.agent === "cursor" && <p>{t("settings.agents.cursor")}</p>}
      {newFolders(agent).map((folder) => (
        <p key={folder}>
          <Icon name="warn" size={13} />
          <span>{t("settings.agents.newFolder", { folder })}</span>
        </p>
      ))}
      <Refusal>{refused}</Refusal>
      <ul role="alert">
        {problemsOf(agent, failed).map(({ path, reason }) => (
          <li key={path}>
            <code>{path}</code>
            <span>{reason}</span>
          </li>
        ))}
      </ul>
      <Files agent={agent} />
    </section>
  );
});

export function AgentsPage() {
  const agents = useAgents();
  /** The last look failed. What is known of the agents stays. */
  const refused = useConnecting(({ refused: last }) =>
    last?.agents.length === 0 ? last.message : null,
  );
  useLook();
  return (
    <>
      <Refusal>{refused}</Refusal>
      {agents
        ? agents.map((agent) => <Agent key={agent.agent} agent={agent} />)
        : !refused && (
            <None>
              <i className="ui-turning" />
              {t("setup.agents.looking")}
            </None>
          )}
    </>
  );
}
