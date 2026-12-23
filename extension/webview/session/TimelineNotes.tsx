// Notes on timeline rows (docs/extension.md sections 4.11, 4.13 and 8.3): a command whose text VS Code
// could not read reliably, a message LEMON delivered at the agent's next tool call, what an agent got
// around the person's words, and a message its agent did not get.
import { useState } from "react";
import type { JournalEvent, Tool } from "../../src/shared/journal";
import { t } from "../l10n";
import { Control } from "./Parts";
import { toolName, type Selected, type Send } from "./presentation";

/**
 * The summary code the host gives the prompt of a message that a pre-tool hook delivered to an
 * observed Codex session (section 4.13, host/src/journal/control.rs).
 */
export const DELIVERED_CODE = "summary.prompt.delivered";
/** The codes of a message its agent did not get, and of one it never confirmed (section 7.1). */
export const NOT_DELIVERED_CODE = "summary.prompt.notDelivered";
export const DELIVERY_UNKNOWN_CODE = "summary.prompt.deliveryUnknown";

/** `(command text uncertain)` after a command recorded with `detail.uncertain` (section 4.11). */
export function UncertainNote({ event }: { event: JournalEvent }) {
  const { detail } = event;
  if (detail.kind !== "command" || !detail.uncertain) return null;
  return (
    <span className="session-uncertain" data-note="uncertain">
      {t("session.commandUncertain")}
    </span>
  );
}

/** `Delivered at the agent's next tool call` under a message delivered through the hooks (section 4.13). */
export function DeliveredNote({ event }: { event: JournalEvent | undefined }) {
  if (event?.detail.kind !== "prompt" || event.summaryCode?.code !== DELIVERED_CODE) return null;
  return (
    <p className="session-meta" data-note="delivered">
      {t("session.deliveredAtToolCall")}
    </p>
  );
}

/**
 * `What Codex got` under words of the person that LEMON sent after a sentence of its own: the reason
 * of a denial (section 8.3). The person's words stand alone; the rest is opened here.
 */
export function SentNote({
  event,
  tool,
}: {
  event: JournalEvent | undefined;
  /** The session's agent, which got them. */
  tool: string;
}) {
  if (event?.detail.kind !== "prompt" || !event.detail.sent) return null;
  return (
    <details className="session-meta" data-note="sent">
      <summary>{t("session.whatAgentGot", { tool: toolName(tool) })}</summary>
      <pre data-scroll="both">{event.detail.sent}</pre>
    </details>
  );
}

/** The messages this window sent again: a timeline that is opened anew still says so. */
const sentAgain = new Map<string, "session.sentAgain" | "session.sentToNew">();

/**
 * Under a message its agent did not get (section 7.1): it says so and sends the same words again,
 * once. A session that has ended takes them to a new session of the same agent. While the composer
 * or the queue holds the words (`held`) they are sent from there, and a message whose words came
 * again is said to be sent. A message the agent may have is only named as such: sent again, the
 * agent could do it twice.
 */
export function UndeliveredNote({
  event,
  selected,
  send,
  held,
}: {
  event: JournalEvent | undefined;
  selected: Selected;
  send: Send;
  held: boolean;
}) {
  const [, redraw] = useState(0);
  if (event?.detail.kind !== "prompt") return null;
  const code = event.summaryCode?.code;
  if (code !== NOT_DELIVERED_CODE && code !== DELIVERY_UNKNOWN_CODE) return null;
  const { host, session } = selected;
  const tool = toolName(session.tool);
  if (code === DELIVERY_UNKNOWN_CODE)
    return (
      <p className="session-meta" data-note="delivery-unknown">
        {t("session.deliveryUnknown", { tool })}
      </p>
    );
  const { text } = event.detail;
  const key = `${host}:${session.id}:${event.id}`;
  const later = selected.events.flatMap(({ id, detail }) =>
    id > event.id && detail.kind === "prompt" ? [detail.text] : [],
  );
  const sent = sentAgain.get(key) ?? (later.includes(text) ? "session.sentAgain" : undefined);
  const ended = session.state === "ended";
  const again = () => {
    if (sentAgain.has(key)) return;
    if (ended)
      send({
        type: "start",
        host,
        workspace: session.workspace,
        tool: session.tool as Tool,
        mode: "direct",
        prompt: text,
        ...(session.process?.model ? { model: session.process.model } : {}),
        tools: session.process?.tools ?? { edit: "ask", bash: "ask", web: "ask" },
      });
    else send({ type: "send", host, session: session.id, text });
    sentAgain.set(key, ended ? "session.sentToNew" : "session.sentAgain");
    redraw((count) => count + 1);
  };
  return (
    <p className="session-meta" data-note="not-delivered">
      {t("session.notDelivered", { tool })}
      {sent ? (
        ` · ${t(sent)}`
      ) : held && later.length === 0 ? null : (
        <>
          {" · "}
          <Control className="link" onClick={again}>
            {t(ended ? "session.sendToNew" : "session.sendAgain")}
          </Control>
        </>
      )}
    </p>
  );
}
