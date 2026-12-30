import { memo, useEffect, useId, useRef, useState } from "react";
import type { AgentFile, AgentState } from "../../../shared/bridge.ts";
import type { Tool } from "../../../shared/journal.ts";
import { AgentMark, AGENTS, Button, Icon, None } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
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
  say,
  signIn,
  useAgents,
  useConnecting,
  useLook,
} from "./connecting.ts";
import { Refusal } from "../Setting.tsx";
import { Joins } from "./Joins.tsx";
import { useOpened } from "./opened.ts";
import { OpenedFile } from "./OpenedFile.tsx";
import { Problem } from "./Problem.tsx";

const PRESS: Record<AgentButton, (agent: Tool) => Promise<unknown>> = {
  install: howToInstall,
  signIn,
  connect: (agent) => connect([agent]),
  disconnect: (agent) => disconnect([agent]),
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
        // One that was begun at a file is shown there.
        const mine =
          doing?.what === button && doing.path === undefined && doing.agents.includes(agent.agent);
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

/** The first button of an agent, of a file of it when one of them can be repaired. */
const buttonOf = (section: Element) =>
  section.querySelector<HTMLElement>("li button") ?? section.querySelector<HTMLElement>("button");

const Agent = memo(function Agent({ agent }: { agent: AgentState }) {
  useLanguage();
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    // The person came back from a file of this agent, and the button that opened it is gone.
    const { left } = useOpened.getState();
    if (left?.agent !== agent.agent || !box.current) return;
    useOpened.setState({ left: null });
    buttonOf(box.current)?.focus();
  }, [agent.agent]);
  const goOn = () => {
    // The button is gone when the file was written, and the dialog has the focus.
    if (box.current && document.activeElement?.contains(box.current))
      buttonOf(box.current)?.focus();
  };
  const failed = useConnecting((state) => state.failed);
  const refused = useConnecting(({ refused: last }) =>
    last?.agents.includes(agent.agent) ? last.message : null,
  );
  const { name } = AGENTS[agent.agent];
  const untrusted = agent.connected !== "no" && agent.trust === "needed";
  return (
    <section ref={box} className="settings-agent" aria-label={name}>
      <header>
        <AgentMark agent={agent.agent} size={18} named />
        <b>{name}</b>
        <span>{stateOf(agent)}</span>
        <Buttons agent={agent} />
      </header>
      {untrusted && agent.agent === "codex" && (
        <p>
          <Icon name="warn" size={13} />
          {/* The trust is given in Codex. The line names the command, and no button copies it
              (docs/inside.md section 1, rule 1). */}
          <span>{t("settings.agents.trust")}</span>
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
        {problemsOf(agent, failed).map((problem) => (
          <Problem key={problem.path} agent={agent.agent} problem={problem} onTried={goOn} />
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
  const file = useOpened((opened) => opened.file);
  useLook();
  if (file) return <OpenedFile file={file} />;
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
      <Joins />
    </>
  );
}
