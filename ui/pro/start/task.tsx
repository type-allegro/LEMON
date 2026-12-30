// The window for a new task (docs/desktop.md section 12.10): what should change, which agent does it
// and where it works. What was typed stays until the work was started.
import { useCallback, useEffect, useRef, useState } from "react";
import type { RunAgentTool } from "../../../shared/coderun.ts";
import type { Tool } from "../../../shared/journal.ts";
import type { AgentState } from "../../../shared/bridge.ts";
import {
  AgentMark,
  AgentMarks,
  AGENTS,
  announce,
  Button,
  Cut,
  Dialog,
  Facts,
  GrowField,
  isEnter,
  Menu,
  Segmented,
  type MenuRow,
} from "../../base/index.ts";
import { InitCard } from "../../git/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { useProject } from "../../state/data.ts";
import { useDecision, useDecisions } from "../../state/decide.ts";
import { holdsCtrl, spokenKeys } from "../../state/keys.ts";
import { useLoaded } from "../../state/loaded.ts";
import { sayProblem } from "../../state/problem.ts";
import { useShell } from "../../state/shell.ts";
import { useTyped, useView } from "../../state/view.ts";
import { titleFrom } from "../data/names.ts";
import { closeDialog, openDialog, usePro } from "../state.ts";
import { beforeStart, showBegun, tellUnbegun, type Started } from "./begun.ts";
import { begunWith, withFile } from "./calc/work.ts";
import "./task.css";

type Who = RunAgentTool | "both";
/** The agents whose program LEMON can lead. */
const LED: readonly RunAgentTool[] = ["claude-code", "codex"];
const toolsOf = (who: Who): readonly RunAgentTool[] => (who === "both" ? LED : [who]);
const isWho = (word: string | undefined): word is Who =>
  word === "both" || LED.some((tool) => tool === word);

/** What a folder without a base for a copy lacks: the person can add it in the window. */
const NEEDS_GIT: ReadonlySet<string | null> = new Set([
  "run.refused.notARepository",
  "run.refused.noCommit",
]);

/** The most letters the host takes. */
const MOST = 20_000;

/** Why an agent cannot start now, null when it can or nobody knows yet. */
function whyNot(agents: readonly AgentState[] | null, tool: Tool): string | null {
  if (agents === null) return null;
  const agent = agents.find((one) => one.agent === tool);
  if (!agent || agent.version === null) return t("agents.missing");
  if (agent.signedIn === "no") return t("agents.signedOut");
  return agent.connected === "no" ? t("agents.notConnected") : null;
}

const nameOf = (who: Who) => (who === "both" ? t("pro.file.both") : AGENTS[who].name);

/** The name of the agent that was chosen last, kept with what is typed. */
const LAST = "start.agent";
/** Counts the tasks that were started: each is a decision of its own. */
let started = 0;

/** The tasks that stand in a field again because they could not begin. */
const back = new Map<string, string[]>();
const under = (tasks: readonly string[]) => tasks.join("\n\n");

/** What was typed since then stays alone. Of two tasks that could not begin, both stand there. */
function giveBack(field: string, text: string): void {
  const { typed, type } = useView.getState();
  const now = typed[field] ?? "";
  const before = now === "" ? [] : (back.get(field) ?? []);
  if (now !== under(before)) return;
  const tasks = [...new Set([...before, text])];
  back.set(field, tasks);
  type(field, under(tasks));
}

interface NewTaskProps {
  file?: string;
  agent?: Tool | "both";
  /** The host has taken the task. A screen that does not select the work says so itself. */
  onStarted?: () => void;
}

export function NewTask({ file, agent, onStarted }: NewTaskProps) {
  const project = useProject();
  const agents = useShell((shell) => shell.agents);
  const opened = usePro(({ dialog }) => (dialog?.kind === "task" ? dialog : null));
  /** The branch whose newest commit the copies begin at (docs/inside.md section 8). */
  const base = opened?.base;
  /** What the field has when the window opens. */
  const words = opened?.words;
  const own = `start.task:${project?.id}`;
  // Such words are about something of their own: what was typed for another task stays in its field.
  const typedIn = words === undefined ? own : `${own}:${words}`;
  const [text, type] = useTyped(typedIn);
  const [last, keepLast] = useTyped(LAST);
  const [asked, ask] = useState<Who | null>(isWho(agent) ? agent : null);
  const [place, choosePlace] = useState<"copy" | "folder">("copy");
  const mode = useView((view) => view.mode);
  const { data: ready, again: askReady } = useLoaded(
    "coderun.ready",
    project && { workspace: project.id },
  );
  /** The folder that got its repository in this window: the card says what it has. */
  const [madeIn, setMadeIn] = useState<string | null>(null);
  const [key] = useState(() => `start.task:${started}`);
  const decision = useDecision(key);
  const { off, busy, refused } = decision;

  const reasonOf = (who: Who): string | null => {
    for (const tool of toolsOf(who)) {
      const why = whyNot(agents, tool);
      if (why !== null) return who === "both" ? `${AGENTS[tool].name}: ${why}` : why;
    }
    return null;
  };
  const free = LED.find((tool) => reasonOf(tool) === null);
  const who = asked ?? (isWho(last) && reasonOf(last) === null ? last : (free ?? "claude-code"));
  const why = reasonOf(who);
  const noCopy = ready?.ready === false ? ready.refused : null;
  const needsGit = noCopy !== null && NEEDS_GIT.has(noCopy.code);
  const whyNoCopy = noCopy && (needsGit ? t("start.task.noCopy") : tc(noCopy));
  // Two agents in one folder would write over each other: each of them always gets a copy. An agent in
  // the folder begins at the folder as it is, so work that begins at a branch gets one too.
  const needsCopy = who === "both" || base !== undefined;
  const where = needsCopy ? "copy" : noCopy ? "folder" : place;
  const isOff = off || project === null || why !== null || (where === "copy" && noCopy !== null);

  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (words !== undefined && !useView.getState().typed[typedIn]) type(words);
  }, [words, type, typedIn]);
  useEffect(() => {
    if (file !== undefined) {
      type(withFile(useView.getState().typed[typedIn] ?? "", file));
    }
  }, [file, type, typedIn]);
  // What was typed before goes on at its end.
  const hold = useCallback((element: HTMLTextAreaElement | null) => {
    field.current = element;
    element?.setSelectionRange(MOST, MOST);
  }, []);

  const close = () => {
    // Nothing was typed for the file: the next window begins empty.
    if (file !== undefined && text === begunWith(file)) type("");
    // They come again with the window that brings them.
    if (text === words) type("");
    closeDialog();
  };
  const leaveBase = () => {
    openDialog({ ...opened, kind: "task", base: undefined });
    announce(t("start.task.base.left"));
    // The button goes with its line.
    field.current?.focus();
  };
  const start = async () => {
    const task = text.trim();
    if (task === "" || project === null) return field.current?.focus();
    if (isOff || busy) return;
    const before = beforeStart();
    const workspace = project.id;
    const send = async (): Promise<Started | null> => {
      if (where === "copy") {
        const run = await decision.send("coderun.start", {
          ...{ workspace, task, title: titleFrom(task) },
          agents: toolsOf(who).map((tool) => ({ tool })),
          ...(base !== undefined && { base }),
        });
        return run && { run: run.answer.id };
      }
      const talk = await decision.send("session.start", {
        ...{ workspace, mode: "direct", prompt: task },
        tool: toolsOf(who)[0]!,
      });
      return talk && { session: talk.answer.session };
    };
    const begun = await send();
    const isOpen = usePro.getState().dialog?.kind === "task";
    if (!begun) {
      // The window was closed meanwhile, and nothing else says why the work did not begin.
      const problem = useDecisions.getState()[key]?.problem;
      if (!isOpen && problem) sayProblem(problem);
      return;
    }
    started += 1;
    // The window can be opened again while the host prepares: what was typed since then stays.
    if (useView.getState().typed[typedIn] === text) type("");
    if (isOpen) closeDialog();
    showBegun(before, begun);
    onStarted?.();
    // The window of the project has it then, whatever this one was opened with.
    if ("run" in begun) tellUnbegun(workspace, begun.run, () => giveBack(own, text));
  };

  const row = (one: Who): MenuRow => {
    const reason = reasonOf(one);
    return {
      id: one,
      text: nameOf(one),
      ...(one === "both" ? { icon: "split" } : { agent: one }),
      off: reason !== null,
      end: reason === null ? undefined : <small className="ui-menu-note">{reason}</small>,
      onChoose: () => {
        ask(one);
        keepLast(one);
      },
    };
  };
  const branch = project?.branch;
  // The card says it with the way to change it. Only two agents, who need a copy, still wait for it.
  const said = needsGit && where === "folder" ? null : whyNoCopy;
  const note =
    said ??
    (where === "folder"
      ? t("start.task.direct")
      : branch
        ? t("start.task.later", { branch })
        : t("start.task.laterProject"));
  return (
    <Dialog
      open
      onClose={close}
      title={t("start.task")}
      icon="plus"
      className="start-task"
      // Somebody opens it to write: the words go into the field without a click (section 15.4).
      start="textarea"
      footnote={note}
      footer={
        <>
          <Button onClick={close}>{t("start.task.cancel")}</Button>
          <Button kind="main" off={isOff} busy={busy} onClick={() => void start()}>
            {t("start.task.start")}
          </Button>
        </>
      }
    >
      <GrowField
        ref={hold}
        label={t("start.task.what")}
        value={text}
        onType={type}
        lines={4}
        maxLength={MOST}
        aria-keyshortcuts={spokenKeys("Ctrl Enter")}
        onKeyDown={(event) => {
          if (!holdsCtrl(event) || !isEnter(event)) return;
          event.preventDefault();
          void start();
        }}
      />
      <Facts
        rows={[
          {
            name: t("start.task.agent"),
            value: (
              <>
                <Menu
                  rows={[row("claude-code"), row("codex"), { kind: "line", id: "or" }, row("both")]}
                >
                  <Button menu>
                    {who === "both" ? (
                      <AgentMarks agents={LED} named />
                    ) : (
                      <AgentMark agent={who} named />
                    )}
                    {nameOf(who)}
                  </Button>
                </Menu>
                {why !== null && <span className="start-task-why">{why}</span>}
              </>
            ),
          },
          {
            name: t("start.task.where"),
            value: (
              <Segmented
                label={t("start.task.where")}
                value={where}
                onChoose={choosePlace}
                choices={[
                  {
                    id: "copy",
                    text: t("start.task.copy"),
                    off: noCopy !== null,
                    why: whyNoCopy ?? undefined,
                  },
                  {
                    id: "folder",
                    text: t("start.task.folder"),
                    off: needsCopy,
                    why: t(who === "both" ? "start.task.bothCopy" : "start.task.base.copy"),
                  },
                ]}
              />
            ),
          },
          ...(base === undefined
            ? []
            : [
                {
                  name: t("start.task.base"),
                  value: (
                    <>
                      <Cut className="start-task-base">
                        <code>{base}</code>
                      </Cut>
                      <Button onClick={leaveBase}>{t("start.task.base.leave")}</Button>
                    </>
                  ),
                },
              ]),
        ]}
      />
      {project && (needsGit || madeIn === project.root) && (
        <div className="start-task-git">
          <InitCard
            root={project.root}
            look={mode === "pro" ? "timeline" : "canvas"}
            // The window has its own dark one, and it works while the card is there.
            isMain={false}
            onDone={() => {
              setMadeIn(project.root);
              askReady();
            }}
          />
        </div>
      )}
      {refused !== null && (
        <p role="alert" className="start-refused">
          {refused}
        </p>
      )}
    </Dialog>
  );
}
