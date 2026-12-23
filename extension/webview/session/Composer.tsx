import { useEffect, useId, useRef, useState, type RefObject } from "react";
import type { Tool } from "../../src/shared/journal";
import type { SessionWindowState } from "../../src/shared/messages";
import type { ToolsChoice } from "../../src/shared/session";
import { currentLanguage, t } from "../l10n";
import { radioGroupKeyDown } from "../radioGroup";
import { hostDown } from "../HostNotice";
import { linkDown } from "../remote/presentation";
import { messageEffect, type MessageEffect } from "../../src/window/send";
import { newRequest, noteText, typedSince, type Note, type Starting } from "./outbox";
import { ButtonGroups } from "../ButtonGroups";
import { Control, Icon, ToolMark } from "./Parts";
import {
  folderFor,
  foldersOn,
  hostSilent,
  isAgent,
  outOfReachReason,
  toolName,
  type Selected,
  type Send,
} from "./presentation";
import { RunFormHost, type RunFormControl } from "./RunFormHost";
import { askingHost, runOff, useRunReady } from "../runs/runReady";

export type ComposerMode = "message" | "newTask";

/**
 * The label key of the composer's submit button, which `ctrl+enter` presses, or null where it has
 * none (a Cursor session takes messages in its own chat): `Start` for a new task, and for a person,
 * git or unlinked session, which takes no message; `Continue in LEMON` for a session of the person's
 * own terminal whose turn is over; else `Send`. The key hint bar names the same button (N5-P2-3).
 */
export function submitLabel(selected: Selected | null, mode: ComposerMode): string | null {
  const agent = selected !== null && isAgent(selected.session);
  if (mode === "newTask" || !agent) return "session.start";
  switch (effectIn(selected)) {
    case "copy":
      return null;
    case "atEnd":
    case "afterContinue":
      return "session.continueWhenDone";
    case "here":
      return "session.continueInLemon";
    default:
      return "session.send";
  }
}

/** The most characters a message or a task holds (section 23.3). */
const TEXT_MAX = 20_000;

/** What a message does in the selected session now. */
function effectIn({ session, approvals, questions }: Selected): MessageEffect {
  const pending = [...approvals, ...questions].filter((item) => item.state === "pending").length;
  return messageEffect(session, pending);
}

const INVITATIONS: Record<Exclude<MessageEffect, "copy" | "unreachable" | "steer">, string> = {
  turn: "next",
  continue: "paused",
  resume: "ended",
  atCall: "atCall",
  here: "here",
  atEnd: "atEnd",
  afterContinue: "afterContinue",
};

/** What the empty field of a session says a message does there (N6-P2-8). */
function invitation(selected: Selected): string {
  const effect = effectIn(selected);
  const tool = toolName(selected.session.tool);
  if (effect === "copy") return t("session.compose.cursor");
  if (effect === "unreachable") return t("session.messageTool", { tool });
  const local = selected.host === "local";
  if (effect === "steer") return t(local ? "session.steer" : "remote.steer", { tool });
  const how = INVITATIONS[effect];
  return t(local ? `session.compose.${how}` : `remote.compose.${how}`, { tool });
}

const toolsNames = ["edit", "bash", "web"] as const;

function Tools({
  choice,
  change,
  off = false,
}: {
  choice: ToolsChoice;
  change: (choice: ToolsChoice) => void;
  /** Desktop does not answer: the choice is shown and cannot change (section 15.4). */
  off?: boolean;
}) {
  const display = toolsNames.map((name) =>
    choice[name] === "allow"
      ? t(`session.${name}`)
      : t("session.ask", { tool: t(`session.${name}`) }),
  );
  const separator = currentLanguage() === "ko" ? " · " : ", ";
  const label = t("session.tools", { tools: [t("session.read"), ...display].join(separator) });
  // The chip counts (N3-P2-7): `Tools: 4 · 2 ask`, Read with the three of the menu. The whole list
  // is its tooltip and the menu it opens, so the row of choices keeps its width.
  const ask = toolsNames.filter((name) => choice[name] !== "allow").length;
  const count = toolsNames.length + 1;
  const summary =
    ask > 0 ? t("session.toolsSummaryAsk", { count, ask }) : t("session.toolsSummary", { count });
  return (
    <details className="session-popup session-tools" open={off ? false : undefined}>
      <summary
        title={label}
        className={off ? "rm-off" : undefined}
        aria-disabled={off || undefined}
        onClick={(event) => {
          if (off) event.preventDefault();
        }}
      >
        <Icon name="tools" />
        <span className="session-tools-label">{summary}</span>
        <Icon name="chevron-down" />
      </summary>
      <div className="session-popup-content">
        {/* Read is always allowed: it is in the list, and there is nothing to choose for it. */}
        <p className="session-tools-fixed">
          <span>{t("session.read")}</span>
          <span>{t("session.readAlways")}</span>
        </p>
        {toolsNames.map((name) => (
          <label key={name}>
            {t(`session.${name}`)}
            <select
              value={choice[name]}
              disabled={off}
              onChange={(event) => {
                if (!off) change({ ...choice, [name]: event.currentTarget.value });
              }}
            >
              <option value="allow">{t("session.allow")}</option>
              <option value="ask">{t("session.askChoice")}</option>
            </select>
          </label>
        ))}
      </div>
    </details>
  );
}

export function Composer({
  place,
  state,
  selected,
  starting = null,
  busy = null,
  mode,
  setMode,
  draft,
  setDraft,
  note = null,
  sent,
  startRun,
  cancelRun,
  input,
  form,
  send,
  firstRun,
  newHost = null,
  runForm,
  draftKey,
  onStart,
  onOff,
}: {
  /** Where the composer stands in the page. It is one for all of them, with the choices of each. */
  place: string | null;
  state: SessionWindowState;
  selected: Selected | null;
  /** The Start on its way: Message mode writes to the session it begins (section 6.5). */
  starting?: Starting | null;
  /** The Start that must be answered before another task starts. */
  busy?: Starting | null;
  mode: ComposerMode;
  setMode: (mode: ComposerMode) => void;
  draft: string;
  setDraft: (draft: string) => void;
  /** Why this text was not taken, when it came back (section 6.5). */
  note?: Note | null;
  /** Start or Send posted the text as `request`: the field is free for the next one, `rest`. */
  sent: (request: string, text: string, rest: string) => void;
  /** Start of the New Run form posted its task as `request`. */
  startRun: (request: string, task: string) => void;
  cancelRun: () => void;
  input: RefObject<HTMLTextAreaElement | null>;
  form: RefObject<HTMLFormElement | null>;
  send: Send;
  firstRun: boolean;
  /** Set by New task in an empty computer group of the list: the new task goes to that computer. */
  newHost?: { host: string } | null;
  /** The New Run form, which `Isolated Run` opens in the composer's place (sections 6.5, 14.7). */
  runForm: RunFormControl;
  /** The text the field holds: a new task, or the message to one session. */
  draftKey: string;
  /** Start asked for a session, which is selected next: `rest` is the message to it so far. */
  onStart: (start: Pick<Starting, "id" | "tool" | "host">, rest: string) => void;
  /** Tells whether Send and Start are off because a host has not answered. */
  onOff?: (off: boolean) => void;
}) {
  const [host, setHost] = useState(state.selected?.host ?? "local");
  useEffect(() => {
    if (newHost) setHost(newHost.host);
  }, [newHost]);
  /** The folder the person chose, on its host: another host has folders of its own. */
  const [picked, setPicked] = useState<{ host: string; folder: string } | null>(null);
  const [tool, setTool] = useState<Tool>(state.composer.tools[0] ?? "claude-code");
  const [model, setModel] = useState("");
  const [isolated, setIsolated] = useState(false);
  const [choices, setChoices] = useState<ToolsChoice | null>(null);
  // The start page and a session each begin with choices of their own.
  const [chosenAt, setChosenAt] = useState(place);
  if (chosenAt !== place) {
    setChosenAt(place);
    setHost(newHost?.host ?? state.selected?.host ?? "local");
    setPicked(null);
    setTool(state.composer.tools[0] ?? "claude-code");
    setModel("");
    setIsolated(false);
    setChoices(null);
  }
  // A session of the other computer brings its host and folder along: a new task beside it goes
  // there, as its button says. Beside another session of the same one the person's choice stays.
  const [besideHost, setBesideHost] = useState(selected?.host);
  if (selected && besideHost !== selected.host) {
    setBesideHost(selected.host);
    setHost(selected.host);
    setPicked(null);
  }
  // A person or git session takes no messages: its composer starts a new task.
  const agent = selected !== null && isAgent(selected.session);
  const waits = starting !== null && mode === "message";
  const isNew = !waits && (mode === "newTask" || !agent);
  const session = waits ? undefined : selected?.session;
  const messageTool = starting?.tool ?? (agent ? selected.session.tool : null);
  const cursor = !isNew && session?.tool === "cursor";
  const folders = foldersOn(state, host);
  // Whether a new task's row has the choice of its host, and of its folder there (section 6.5).
  const hostChoice = isNew && state.hosts.some((item) => item.id !== "local");
  const folderChoice = isNew && folders.length > 1;
  const workspace = folderFor(
    state,
    host,
    picked?.host === host && folders.some(({ id }) => id === picked.folder)
      ? picked.folder
      : selected?.host === host
        ? selected.session.workspace
        : undefined,
  );
  const folder = folders.find(({ id }) => id === workspace);
  // The host has not answered for the folder of this window yet: the task goes once it has.
  const awaited = isNew && !folders.length && host === "local" && !!state.start;
  const runnable = state.composer.tools.includes(tool);
  // What a paste left out (N4), with the end of what it put in: the note goes with those words.
  const [cut, setCut] = useState<{ count: number; tail: string } | null>(null);
  const cutBy =
    cut && (cut.tail ? draft.includes(cut.tail) : draft.length >= TEXT_MAX) ? cut.count : 0;
  // A desktop session (section 15.4): steered on desktop, and off while desktop does not answer.
  const onDesktop = selected !== null && selected.host !== "local";
  // This computer's host not answering turns off what goes to it (section 6.10).
  const goesTo = (isNew ? host : waits ? starting.host : selected?.host) ?? "local";
  const local = goesTo === "local";
  const down =
    hostSilent(state, goesTo) ||
    (local
      ? hostDown(state.reach)
      : linkDown(state.hosts.find((item) => item.id === goesTo && item.id !== "local")));
  // Until the Start before is answered there is no session to send to, and no second task starts.
  const early = waits ? starting : isNew ? busy : null;
  const off = down || early !== null;
  const mute = !isNew && session !== undefined && messageEffect(session) === "unreachable";
  useEffect(() => onOff?.(off || mute), [onOff, off, mute]);
  const placeholder = waits
    ? t(local ? "session.steer" : "remote.steer", { tool: toolName(starting.tool) })
    : isNew || !selected
      ? t(firstRun || !selected ? "session.describeTask" : "session.newTaskPrompt")
      : invitation(selected);
  useEffect(() => {
    if (!runnable && state.composer.tools[0]) {
      setTool(state.composer.tools[0]);
      setModel("");
    }
  }, [runnable, state.composer.tools]);
  // An existing session's picker shows the stored choice of the latest state and changes it with
  // `session.tools`. Only a session LEMON drives has one: an attached Codex session's approvals
  // follow its TUI's own policy, and it keeps its process when it detaches (section 7.4).
  const choice = isNew
    ? (choices ?? state.composer.toolsChoice)
    : (session?.process?.tools ?? state.composer.toolsChoice);
  const sessionTools = !isNew && !!session?.process && session.control === "driven";
  const text = draft.trim();
  // The host that holds the folder says whether a Run can start in it. Without a folder there is
  // nothing to say of it: Start is off for that and says so.
  useRunReady(host, isNew && !down ? workspace : undefined, (at, folder) =>
    send({ type: "runReady", host: at, workspace: folder }),
  );
  const isolationOff = workspace
    ? runOff(state, host, workspace)
    : awaited
      ? askingHost(host)
      : null;
  // Isolated Run opens the form in the composer's place with the text. The choice stands whatever
  // the host says: the form then waits or says why, and no agent starts in the folder itself
  // because an answer came as the person pressed Start.
  const toForm = isNew && isolated;
  // Start and Send are off until there is a text, in either place (N4-P2-13): an empty task opened
  // the New Run form while This folder's Start, on the start screens too, stayed off.
  const over = text.length - TEXT_MAX;
  const disabled =
    off || mute || !text || over > 0 || (isNew && ((!workspace && !awaited) || !runnable));
  const id = useId();
  // The field as `ctrl+enter` found it. The key goes to VS Code and comes back as a message a moment
  // later (section 6.10); what the person typed in that moment is the next text, not this one.
  const pressed = useRef<{ text: string; from: number; to: number } | null>(null);
  // In the normal colors: why the text is back above the field; under it what a paste left out or
  // how much is too long, and that sending is off. A placeholder says none of them: its color is too faint
  // for a state (N6-P2-9).
  const notes: { key: string; text: string; warn: boolean }[] = [
    ...(note ? [{ key: "note", text: noteText(note), warn: true }] : []),
    ...(over > 0
      ? [
          {
            key: "long",
            text: t("session.compose.tooLong", { count: over, max: TEXT_MAX }),
            warn: true,
          },
        ]
      : cutBy > 0
        ? [
            {
              key: "cut",
              text: t("session.compose.cut", { count: cutBy, max: TEXT_MAX }),
              warn: true,
            },
          ]
        : []),
    ...(down
      ? [
          {
            key: "off",
            text: t(local ? "common.host.sendingOff" : "remote.sendingOff"),
            warn: false,
          },
        ]
      : early
        ? [
            {
              key: "early",
              text: t(waits ? "session.compose.starting" : "session.compose.startingFirst", {
                tool: toolName(early.tool),
              }),
              warn: false,
            },
          ]
        : mute
          ? [{ key: "off", text: outOfReachReason(session), warn: false }]
          : isNew && !workspace && !awaited
            ? [
                {
                  key: "folder",
                  text: t(
                    `session.compose.${folders.length ? "chooseFolder" : "noFolder"}${local ? "" : ".desktop"}`,
                  ),
                  warn: false,
                },
              ]
            : []),
  ];
  const newRun = runForm.form && (
    <RunFormHost
      key={runForm.form.number}
      state={state}
      open={runForm.form}
      send={send}
      form={form}
      start={startRun}
      cancel={cancelRun}
    />
  );
  const noteLine = ({ key, text: said, warn }: (typeof notes)[number]) =>
    warn ? (
      <p className="session-returned" key={key} id={`${id}-${key}`} role="alert">
        <Icon name="warning" />
        <span>{said}</span>
      </p>
    ) : (
      <p className="session-meta session-composer-off" key={key} id={`${id}-${key}`} role="status">
        {said}
      </p>
    );
  const composer = (
    <form
      className="session-composer"
      ref={form}
      onSubmit={(event) => {
        event.preventDefault();
        const at = pressed.current;
        pressed.current = null;
        if (disabled || cursor) return;
        if (toForm) {
          runForm.open({ task: text, tool, model, host, workspace });
          return;
        }
        const rest = at ? typedSince(at, draft) : "";
        const now = at && rest ? at.text.trim() : text;
        if (!now) return;
        const request = newRequest();
        if (isNew) {
          send({
            type: "start",
            host,
            workspace: workspace ?? null,
            tool,
            mode: "direct",
            prompt: now,
            ...(model ? { model } : {}),
            tools: choice,
            request,
          });
          sent(request, now, "");
          // The composer is the message composer of the session that starts (6.5).
          setMode("message");
          onStart({ id: request, tool, host }, rest);
        } else if (selected) {
          const { host: to, session: target } = selected;
          send({ type: "send", host: to, session: target.id, text: now, request });
          sent(request, now, rest);
        }
      }}
    >
      {/* Why the text is back stands above it, as the host said it (section 6.5). */}
      {notes.filter(({ key }) => key === "note").map(noteLine)}
      <textarea
        ref={input}
        value={draft}
        maxLength={TEXT_MAX}
        readOnly={mute}
        rows={1}
        aria-label={placeholder}
        placeholder={placeholder}
        data-draft={draftKey}
        aria-describedby={notes.map(({ key }) => `${id}-${key}`).join(" ") || undefined}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !event.ctrlKey) return;
          const { value, selectionStart: from, selectionEnd: to } = event.currentTarget;
          pressed.current = { text: value, from, to };
        }}
        onPaste={(event) => {
          // The field takes what fits and drops the rest without a word.
          const field = event.currentTarget;
          const pasted = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
          const kept = field.value.length - (field.selectionEnd - field.selectionStart);
          const room = Math.max(0, TEXT_MAX - kept);
          if (pasted.length > room)
            setCut({
              count: cutBy + pasted.length - room,
              tail: pasted.slice(0, room).slice(-64),
            });
        }}
      />
      {notes.filter(({ key }) => key !== "note").map(noteLine)}
      <div className="session-composer-controls">
        {messageTool && (
          <div
            className="session-segments"
            role="radiogroup"
            aria-label={t("common.composer.mode")}
            onKeyDown={radioGroupKeyDown}
          >
            <Control
              role="radio"
              icon={!isNew ? "check" : undefined}
              aria-checked={!isNew}
              tabIndex={!isNew ? 0 : -1}
              onClick={() => setMode("message")}
            >
              {t("session.messageTool", { tool: toolName(messageTool) })}
            </Control>
            <Control
              role="radio"
              icon={isNew ? "check" : undefined}
              aria-checked={isNew}
              tabIndex={isNew ? 0 : -1}
              onClick={() => setMode("newTask")}
            >
              {t(onDesktop ? "remote.newTaskOn" : "session.newTask")}
            </Control>
          </div>
        )}
        {/* Send goes to a second row with Tools, and Tools with the choice beside it. */}
        <ButtonGroups last={isNew ? Math.max(2, 1 + Number(hostChoice) + Number(folderChoice)) : 2}>
          {isNew && (
            <>
              {/* One tool and model picker (section 6.5): `Claude Code claude-sonnet-5`. The
                native select lies over its label, so it opens the platform's own list. */}
              <label className="session-agent-picker">
                <ToolMark tool={tool} />
                <span className="session-agent-name">{toolName(tool)}</span>
                {/* The model is always named (section 6.5): the agent's own default until one is
                  chosen, which is what Start then uses. */}
                <span className="session-agent-model">{model || t("session.defaultModel")}</span>
                <Icon name="chevron-down" />
                <select
                  aria-label={t("session.agentModel")}
                  value={`${tool}\n${model}`}
                  onChange={(event) => {
                    const [nextTool = tool, nextModel = ""] = event.currentTarget.value.split("\n");
                    setTool(nextTool as Tool);
                    setModel(nextModel);
                  }}
                >
                  {(state.composer.tools.length
                    ? state.composer.tools
                    : (["claude-code", "codex"] as const)
                  ).flatMap((value) => [
                    <option key={value} value={`${value}\n`}>
                      {toolName(value)}
                    </option>,
                    ...(state.composer.models[value] ?? []).map((name) => (
                      <option key={`${value}:${name}`} value={`${value}\n${name}`}>
                        {`${toolName(value)} ${name}`}
                      </option>
                    )),
                  ])}
                </select>
              </label>
              <div
                className="session-segments"
                role="radiogroup"
                aria-label={t("common.composer.place")}
                onKeyDown={radioGroupKeyDown}
              >
                <Control
                  icon={isolated ? "folder" : "check"}
                  role="radio"
                  aria-checked={!isolated}
                  tabIndex={isolated ? -1 : 0}
                  onClick={() => setIsolated(false)}
                >
                  {t("session.thisFolder")}
                </Control>
                <Control
                  icon={isolated ? "check" : "git-branch"}
                  role="radio"
                  aria-checked={isolated}
                  tabIndex={isolated ? 0 : -1}
                  disabled={isolationOff !== null && !isolated}
                  title={isolationOff?.text}
                  onClick={() => setIsolated(true)}
                >
                  {t("session.isolatedRun")}
                </Control>
              </div>
            </>
          )}
          {(isNew || sessionTools) && (
            <Tools
              key={place}
              choice={choice}
              off={down}
              change={(next) => {
                if (isNew) setChoices(next);
                else if (selected)
                  send({
                    type: "tools",
                    host: selected.host,
                    session: selected.session.id,
                    tools: next,
                  });
              }}
            />
          )}
          {hostChoice && (
            <select
              aria-label={t("session.host")}
              value={host}
              onChange={(event) => setHost(event.currentTarget.value)}
            >
              {state.hosts.map((item) => (
                <option key={item.id} value={item.id}>
                  {t(item.id === "local" ? "run.form.host.local" : "session.newOnDesktop")}
                </option>
              ))}
            </select>
          )}
          {folderChoice && (
            <select
              className="session-folder"
              aria-label={t("run.form.folder")}
              value={workspace ?? ""}
              onChange={(event) => setPicked({ host, folder: event.currentTarget.value })}
            >
              {!workspace && <option value="">{t("run.form.chooseFolder")}</option>}
              {folders.map(({ id: value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
          {!isNew && !cursor && (
            <Control
              className={`session-primary session-send${down || mute ? " rm-off" : ""}`}
              type="submit"
              icon="send"
              shortcut="send"
              disabled={disabled}
            >
              {t((waits ? null : submitLabel(selected, mode)) ?? "session.send")}
            </Control>
          )}
        </ButtonGroups>
      </div>
      {isNew && (
        <div className="session-composer-end">
          <p className="session-meta">
            {isolated
              ? (isolationOff?.text ?? t("session.isolatedHelp", { tool: toolName(tool) }))
              : t(isolationOff ? "session.modeHelp.off" : "session.modeHelp", {
                  reason: isolationOff?.text ?? "",
                  workspace: !folder
                    ? (awaited && state.start?.workspace) || t("session.chosenFolder")
                    : host === "local"
                      ? folder.label
                      : t("remote.folderOnHost", {
                          folder: folder.label,
                          host: t("run.form.host.desktop"),
                        }),
                })}
          </p>
          <Control
            className="session-primary"
            type="submit"
            icon="play"
            shortcut="send"
            disabled={disabled}
          >
            {t("session.start")}
          </Control>
        </div>
      )}
      {cursor && (
        <div className="session-composer-end">
          <p className="session-meta">{t("session.cursorHelp")}</p>
          <Control
            disabled={!text}
            onClick={() => {
              input.current?.select();
              document.execCommand("copy");
            }}
          >
            {t("session.copy")}
          </Control>
          <Control onClick={() => send({ type: "openCursorChat" })}>
            {t("session.cursorChat")}
          </Control>
        </div>
      )}
    </form>
  );
  // The New Run form takes the composer's place; the form of a Run its host has not answered yet
  // is kept behind the composer.
  return (
    <>
      {newRun}
      {!runForm.seed && composer}
    </>
  );
}
