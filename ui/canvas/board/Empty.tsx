// The board before there is a plan (SPEC.md chapter 8 of the reference): how a conversation calls
// LEMON, from each agent that is connected, or that none is, and below it the way to begin here
// (docs/desktop.md section 11.9).
import { useMemo } from "react";
import { useCopy } from "../../base/copy.ts";
import { rowsOf } from "../../common/calling/rows.ts";
import { AgentMark, agentName } from "../../kit/AgentMark.tsx";
import { KitButton } from "../../kit/KitButton.tsx";
import { KitIcon } from "../../kit/KitIcon.tsx";
import { StateMark } from "../../kit/StateMark.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import type { Scene } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { openSettings } from "../../settings/page.ts";
import { useNoProject } from "../../state/data.ts";
import { useShell } from "../../state/shell.ts";
import { Begin } from "../../timeline/before/Begin.tsx";
import "./board.css";

const connect = () => openSettings("agents");

export interface EmptyBoard {
  /** A conversation that called is still there, so its plan may come. */
  isCalled: boolean;
  /** The project has a conversation, which may have ended: it keeps its pill (docs/inside.md 3). */
  hasTalk: boolean;
}

const NOT_CALLED: EmptyBoard = { isCalled: false, hasTalk: false };
const emptyOf = (scene: Scene | null): EmptyBoard | null =>
  scene && scene.plan === null
    ? {
        isCalled: scene.calls.some(({ state }) => state !== "ended"),
        hasTalk: scene.calls.length > 0,
      }
    : null;

/**
 * Null while there is a plan to show, or nothing is known yet. Else what the project has of
 * conversations: in a window without a project there is none.
 */
export function useEmpty(): EmptyBoard | null {
  const none = useNoProject();
  const empty = useScene("waits", emptyOf);
  return none ? NOT_CALLED : empty;
}

function Command({ text }: { text: string }) {
  const { state, copy } = useCopy();
  return (
    <button
      type="button"
      aria-label={t("canvas.empty.copy", { command: text })}
      onClick={() => void copy(text)}
    >
      <code>{text}</code>
      <KitIcon name={state === "copied" ? "check" : "copy"} size={14} />
    </button>
  );
}

/** `isCalled`: a conversation called LEMON and has no plan yet. */
export function Empty({ isCalled }: { isCalled: boolean }) {
  useLanguage();
  const agents = useShell((shell) => shell.agents);
  const rows = useMemo(() => rowsOf(agents), [agents]);
  const title = isCalled
    ? t("canvas.empty.called")
    : t(rows.length > 0 ? "canvas.empty.title" : "canvas.empty.noAgents");
  return (
    <div className="cv-empty">
      <div className="cv-empty-block">
        <StateMark state="todo" />
        <b>{title}</b>
      </div>
      {!isCalled && rows.length > 0 && (
        <ul>
          {rows.map(({ agent, text }) => (
            <li key={agent}>
              <AgentMark agent={agent} size={17} named />
              <span>{agentName(agent, true)}</span>
              {text === null ? (
                <button type="button" onClick={connect}>
                  {t("canvas.empty.connect")}
                </button>
              ) : (
                <Command text={text} />
              )}
            </li>
          ))}
        </ul>
      )}
      {!isCalled && rows.length === 0 && (
        <div className="cv-empty-none">
          <p>{t("canvas.empty.note")}</p>
          <KitButton kind="dark" onClick={connect}>
            {t("canvas.empty.connect")}
          </KitButton>
        </div>
      )}
      {!isCalled && <Begin />}
    </div>
  );
}
