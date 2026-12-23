// The New Run form (docs/extension.md section 14.7): the task, 1 to 6 agents (tool, model and an
// extra instruction each, `Add agent`), the verify command, the host and its folder, which the form
// always says and asks for when the host has several projects. `Start` posts `newRun`;
// the extension creates the Run and opens its tab. The session window mounts it in the composer's
// place for `Isolated Run` and `lemon.newRun` (session/RunFormHost.tsx); it takes plain props, so
// it is tested alone.
import { useEffect, useId, useRef, useState, type Ref } from "react";
import type { FromWebview } from "../../src/shared/messages";
import type { RunAgentTool } from "../../src/shared/coderun";
import { MESSAGE_LIMITS } from "../../src/shared/messages";
import { t } from "../l10n";
import { toolName } from "./model";
import { useRunReady, type RunOff } from "./runReady";
import "./runs.css";

export const MAX_AGENTS = 6;
const TOOLS: RunAgentTool[] = ["claude-code", "codex"];

/** A folder the Run can go to. */
export interface RunFormFolder {
  workspace: string;
  label: string;
  /** The verify command the form shows for it (section 14.4); "" when none is known. */
  verify: string;
  /** Why no Run can start in it, or that its host is asked: Start is off meanwhile. */
  off?: RunOff | null;
}

/** A host the Run can go to, with its folders. */
export interface RunFormHostChoice {
  id: string;
  label: string;
  folders: RunFormFolder[];
  /** The workspace of the folder chosen first; without one the person has to choose. */
  folder?: string;
  /** Another computer (desktop): its workspace's files, and so its verify command, are there. */
  remote?: boolean;
  /** Its link is down: Start is off while it is the chosen host (section 15.4). */
  down?: boolean;
}

/** An agent the form starts with. */
export interface RunFormAgent {
  tool: RunAgentTool;
  model?: string;
}

interface AgentRow {
  key: number;
  tool: RunAgentTool;
  model: string;
  extra: string;
}

export interface NewRunFormProps {
  /** The hosts the Run can go to, this computer first. */
  hosts: RunFormHostChoice[];
  /** The host chosen first; the first host when it is not one of them. */
  host?: string;
  /** The task text the form starts with (the composer's text for `Isolated Run`). */
  task?: string;
  /** Agents the form starts with; one Claude Code agent by default, the composer's for `Isolated Run`. */
  agents?: RunFormAgent[];
  post(message: FromWebview): void;
  /** Asks the host whether a Run can start in the folder; the answer is the folder's `off`. */
  ask?(host: string, workspace: string): void;
  /** Called after Start posted `newRun`. */
  onStart?(): void;
  onCancel?(): void;
  /** The form element: the session window submits it with `ctrl+enter` (section 6.10). */
  formRef?: Ref<HTMLFormElement>;
}

/** A field's hint while it is empty: a narrow form ends it with "…", and the tooltip has it whole. */
const hint = (value: string, words: string) => ({
  placeholder: words,
  title: value ? undefined : words,
});

export function NewRunForm({
  hosts,
  host: initialHost,
  task: initialTask = "",
  agents: initialAgents = [{ tool: "claude-code" }],
  post,
  ask,
  onStart,
  onCancel,
  formRef,
}: NewRunFormProps) {
  const id = useId();
  const taskField = useRef<HTMLTextAreaElement>(null);
  const [title, setTitle] = useState("");
  const [task, setTask] = useState(initialTask);
  const [host, setHost] = useState(
    hosts.some((h) => h.id === initialHost) ? initialHost! : (hosts[0]?.id ?? "local"),
  );
  const chosen = hosts.find((h) => h.id === host) ?? hosts[0];
  // The folder the person chose on each host.
  const [picked, setPicked] = useState<Partial<Record<string, string>>>({});
  const folders = chosen?.folders ?? [];
  const folder =
    folders.find((item) => item.workspace === picked[chosen!.id]) ??
    folders.find((item) => item.workspace === chosen!.folder);
  // The verify command follows the chosen folder until the person changes it.
  const [verify, setVerify] = useState<string | null>(null);
  const shownVerify = verify ?? folder?.verify ?? "";
  const [rows, setRows] = useState<AgentRow[]>(() =>
    initialAgents
      .slice(0, MAX_AGENTS)
      .map((agent, key) => ({ key, tool: agent.tool, model: agent.model ?? "", extra: "" })),
  );
  const [next, setNext] = useState(initialAgents.length);
  const [error, setError] = useState<string | null>(null);
  const down = chosen?.down === true;
  useRunReady(chosen?.id ?? "local", down ? undefined : folder?.workspace, ask);
  const off = down ? null : (folder?.off ?? null);

  useEffect(() => taskField.current?.focus(), []);

  const update = (key: number, change: Partial<AgentRow>) =>
    setRows((list) => list.map((row) => (row.key === key ? { ...row, ...change } : row)));

  const start = () => {
    if (down || off || !chosen || !folder) return;
    const text = task.trim();
    if (!text) {
      setError(t("run.form.needTask"));
      return;
    }
    if (text.length > MESSAGE_LIMITS.prompt) {
      setError(t("run.form.taskTooLong", { count: MESSAGE_LIMITS.prompt }));
      return;
    }
    if (rows.length === 0) {
      setError(t("run.form.needAgent"));
      return;
    }
    setError(null);
    post({
      type: "newRun",
      host: chosen.id,
      workspace: folder.workspace,
      ...(title.trim() ? { title: title.trim() } : {}),
      task: text,
      agents: rows.map((row) => ({
        tool: row.tool,
        ...(row.model.trim() ? { model: row.model.trim() } : {}),
        ...(row.extra.trim() ? { extra: row.extra.trim() } : {}),
      })),
      verify: shownVerify.trim(),
    });
    onStart?.();
  };

  return (
    <form
      ref={formRef}
      className="rn-form"
      aria-labelledby={`${id}-title`}
      onSubmit={(event) => {
        event.preventDefault();
        start();
      }}
    >
      <h2 className="rn-form-title" id={`${id}-title`}>
        {t("run.form.title")}
      </h2>
      <label>
        <span>{t("run.form.task")}</span>
        <textarea
          ref={taskField}
          rows={3}
          value={task}
          placeholder={t("run.form.taskPlaceholder")}
          onChange={(event) => setTask(event.target.value)}
        />
      </label>
      <fieldset className="rn-form-agents">
        <legend>{t("run.form.agents", { count: rows.length, max: MAX_AGENTS })}</legend>
        {rows.map((row, index) => (
          <div className="rn-form-agent" key={row.key}>
            <label>
              <span>{t("run.form.tool", { number: index + 1 })}</span>
              <select
                value={row.tool}
                onChange={(event) => update(row.key, { tool: event.target.value as RunAgentTool })}
              >
                {TOOLS.map((tool) => (
                  <option key={tool} value={tool}>
                    {toolName(tool)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t("run.form.model")}</span>
              <input
                value={row.model}
                {...hint(row.model, t("run.form.modelPlaceholder"))}
                onChange={(event) => update(row.key, { model: event.target.value })}
              />
            </label>
            <label>
              <span>{t("run.form.extra")}</span>
              <input
                value={row.extra}
                {...hint(row.extra, t("run.form.extraPlaceholder"))}
                onChange={(event) => update(row.key, { extra: event.target.value })}
              />
            </label>
            <button
              type="button"
              className="rn-btn secondary"
              disabled={rows.length === 1}
              aria-label={t("run.form.removeAgent", { number: index + 1 })}
              title={t("run.form.removeAgent", { number: index + 1 })}
              onClick={() => setRows((list) => list.filter((r) => r.key !== row.key))}
            >
              <span className="codicon codicon-close" aria-hidden="true" />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="rn-btn secondary"
          disabled={rows.length >= MAX_AGENTS}
          onClick={() => {
            const last = rows[rows.length - 1]?.tool ?? "claude-code";
            setRows((list) => [
              ...list,
              { key: next, tool: last === "codex" ? "claude-code" : "codex", model: "", extra: "" },
            ]);
            setNext((n) => n + 1);
          }}
        >
          <span className="codicon codicon-add" aria-hidden="true" />
          <span>{t("run.form.addAgent")}</span>
        </button>
      </fieldset>
      {/* Title, verify command, host and folder share a row, which wraps where the form is narrow:
          the whole form fits in the composer's place of the session window. */}
      <div className="rn-form-row">
        <label>
          <span>{t("run.form.runTitle")}</span>
          <input
            value={title}
            {...hint(title, t("run.form.titlePlaceholder"))}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label>
          <span>{t("run.form.verify")}</span>
          <input
            className="rn-mono"
            value={shownVerify}
            {...hint(
              shownVerify,
              t(chosen?.remote ? "run.form.verifyOnDesktop" : "run.form.verifyPlaceholder"),
            )}
            aria-describedby={`${id}-verify-hint`}
            onChange={(event) => setVerify(event.target.value)}
          />
        </label>
        {hosts.length > 1 ? (
          <label>
            <span>{t("run.form.host")}</span>
            <select value={host} onChange={(event) => setHost(event.target.value)}>
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {chosen && folders.length > 1 ? (
          <label>
            <span>{t("run.form.folder")}</span>
            <select
              value={folder?.workspace ?? ""}
              aria-describedby={`${id}-place`}
              onChange={(event) => setPicked({ ...picked, [chosen.id]: event.target.value })}
            >
              {folder ? null : <option value="">{t("run.form.chooseFolder")}</option>}
              {folders.map((item) => (
                <option key={item.workspace} value={item.workspace}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <span className="rn-muted rn-form-hint" id={`${id}-verify-hint`}>
          {t("run.form.verifyHint")}
          {/* A placeholder is no value: an empty field says what the Run does without one. */}
          {shownVerify.trim() ? null : <> {t("run.form.verifyEmpty")}</>}
        </span>
      </div>
      {chosen ? (
        <p id={`${id}-place`} className="rn-form-place" role={folder ? undefined : "status"}>
          {folder
            ? t(chosen.remote ? "run.form.goesTo.desktop" : "run.form.goesTo.local", {
                folder: folder.label,
              })
            : t(chosen.remote ? "run.form.needFolder.desktop" : "run.form.needFolder.local")}
        </p>
      ) : null}
      {down ? (
        <p className="rn-form-down" role="status">
          <span className="codicon codicon-warning" aria-hidden="true" />
          {t(chosen?.remote ? "run.form.hostDown" : "common.host.startOff")}
        </p>
      ) : null}
      {off ? (
        <p className="rn-form-down" role="status">
          <span
            className={`codicon codicon-${off.asking ? "loading codicon-modifier-spin" : "warning"}`}
            aria-hidden
          />
          <span>{off.text}</span>
        </p>
      ) : null}
      {error ? (
        <p className="rn-form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="rn-form-buttons">
        {onCancel ? (
          <button type="button" className="rn-btn secondary" onClick={onCancel}>
            {t("run.form.cancel")}
          </button>
        ) : null}
        {/* The one primary action of the form: in the session window it takes the look of Send
            and Start there (webview.css `session-primary`), and is off as theirs is until there is
            a task (N4-P2-13). */}
        <button
          type="submit"
          className="rn-btn primary session-primary"
          disabled={down || off !== null || !folder || !task.trim()}
        >
          <span className="codicon codicon-play" aria-hidden="true" />
          <span>{t("run.form.start")}</span>
        </button>
      </div>
    </form>
  );
}
