// The timeline of a project nobody called yet (SPEC.md chapter 10, `#pro-before`): the empty board
// with the line of now, how a conversation calls LEMON, and below it the way to begin here
// (docs/desktop.md section 11.9). Nothing waits or is estimated.
import { useMemo } from "react";
import type { CallRow } from "../../base/HowToCall.tsx";
import { useCopy } from "../../base/copy.ts";
import { rowsOf } from "../../common/calling/rows.ts";
import { AgentMark, agentName, KitButton, KitIcon } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { openSettings } from "../../settings/page.ts";
import { useShell } from "../../state/shell.ts";
import { Begin } from "./Begin.tsx";
import "./before.css";

const connect = () => openSettings("agents");

/** What is typed in the conversation. A press copies it, and the icon says for a moment that it did. */
function Words({ text }: { text: string }) {
  const { state, copy } = useCopy();
  return (
    <KitButton
      small
      aria-label={t("notice.copy", { command: text })}
      onClick={() => void copy(text)}
    >
      <code>{text}</code>
      <KitIcon
        name={({ idle: "copy", copied: "check", failed: "triangle-alert" } as const)[state]}
        size={14}
      />
    </KitButton>
  );
}

function Way({ agent, text }: CallRow) {
  const name = agentName(agent, true);
  return (
    <li>
      <AgentMark agent={agent} size={17} named />
      <span>{name}</span>
      {text === null ? (
        <KitButton small aria-label={t("setup.agents.choose", { agent: name })} onClick={connect}>
          {t("agents.connect")}
        </KitButton>
      ) : (
        <Words text={text} />
      )}
    </li>
  );
}

export function Before() {
  useLanguage();
  const agents = useShell((shell) => shell.agents);
  const rows = useMemo(() => rowsOf(agents), [agents]);
  return (
    <section className="tl-before" aria-label={t("time.before.label")}>
      <div className="tl-before-line" />
      <div className="tl-before-now">
        <span>{t("time.before.now")}</span>
      </div>
      <div className="tl-before-words">
        {rows.length > 0 ? (
          <>
            <h1>{t("time.before.title")}</h1>
            <ul>
              {rows.map((row) => (
                <Way key={row.agent} {...row} />
              ))}
            </ul>
            <p>{t("time.before.text")}</p>
          </>
        ) : (
          <>
            <h1>{t("parts.notConnected.title")}</h1>
            <p>{t("parts.notConnected.note")}</p>
            <KitButton kind="dark" onClick={connect}>
              {t("parts.notConnected.open")}
            </KitButton>
          </>
        )}
        <Begin />
      </div>
    </section>
  );
}
