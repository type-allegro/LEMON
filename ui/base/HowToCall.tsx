import type { Tool } from "../../shared/journal.ts";
import { t } from "../l10n/index.ts";
import { Button } from "./Button.tsx";
import { CopyButton } from "./Command.tsx";
import { AgentMark } from "./Logo.tsx";
import { AGENTS } from "./product.ts";
import "./HowToCall.css";

export interface CallRow {
  agent: Tool;
  /** What a person types in its conversation. Null: LEMON has to be connected to it first. */
  text: string | null;
}

export interface HowToCallProps {
  /** Empty when no agent is connected: then the card says that. */
  rows: readonly CallRow[];
  /** Leads to where agents are connected. */
  onConnect: () => void;
}

/** How a conversation calls LEMON, said the same way in both modes. */
export function HowToCall({ rows, onConnect }: HowToCallProps) {
  if (!rows.length)
    return (
      <section className="ui-call ui-call-none">
        <h1>{t("parts.notConnected.title")}</h1>
        <p>{t("parts.notConnected.note")}</p>
        <Button kind="main" onClick={onConnect}>
          {t("parts.notConnected.open")}
        </Button>
      </section>
    );
  return (
    <section className="ui-call">
      <h1>{t("parts.howToCall.title")}</h1>
      <ul>
        {rows.map(({ agent, text }) => (
          <li key={agent}>
            <AgentMark agent={agent} named />
            <b>{AGENTS[agent].name}</b>
            {text === null ? (
              <Button
                aria-label={t("setup.agents.choose", { agent: AGENTS[agent].name })}
                onClick={onConnect}
              >
                {t("agents.connect")}
              </Button>
            ) : (
              <>
                <code>{text}</code>
                <CopyButton text={text} name={t("notice.copy", { command: text })} />
              </>
            )}
          </li>
        ))}
      </ul>
      <p>{t("parts.howToCall.note")}</p>
    </section>
  );
}
