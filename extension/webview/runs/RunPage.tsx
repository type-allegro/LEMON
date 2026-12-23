// The `Run #n` editor tab (docs/extension.md section 14.7): the header with the state chip and the
// six stages, one card per agent, the merge and verify box, and the footer. Every string comes from
// t() (area `run`) or is a host sentence (tc); colors come only from `--vscode-*` variables
// (runs.css). The components take plain props, so the session window can show a Run's parts too.
// An agent card lists its plan and steps with the timeline's step components (steps/StepList.tsx,
// section 9.1), so a step reads the same, with the same provenance badge, in both places.
import { useEffect, useId, useState, type ReactNode } from "react";
import { parsePrices, type PriceTable } from "../../src/prices";
import { kindWord } from "../../src/shared/kind";
import type { FromWebview, RunState } from "../../src/shared/messages";
import type { Session } from "../../src/shared/journal";
import type { Coded } from "../../src/shared/journal";
import type { Step } from "../../src/shared/session";
import { timeOfDay } from "../../src/shared/time";
import type { PageProps } from "../App";
import { HostNotice, hostDown } from "../HostNotice";
import { currentLanguage, keyLabel, t, tc } from "../l10n";
import { HostLine } from "../remote/HostLine";
import { elapsed } from "../session/presentation";
import { AgentSteps } from "../steps/StepList";
import { RunTokens } from "../usage/UsagePanel";
import { ButtonGroups } from "../ButtonGroups";
import { keep } from "../words";
import {
  MOST_PLACES,
  STAGES,
  actorClass,
  agentByLetter,
  agentChip,
  agentModel,
  agentName,
  agentWorking,
  appliedTotals,
  cardSteps,
  checkedAttempt,
  conflictPlaces,
  footerKind,
  couldNotStart,
  isOpen,
  mergeCounts,
  openConflicts,
  planLeft,
  runChip,
  shownLines,
  stageMarks,
  toolLetter,
  toolMarkClass,
  toolName,
  viewOf,
  worktreeCheck,
  type ChipTone,
  type ConflictSide,
  type RunAgentView,
  type RunConflictView,
  type RunView,
  type StageMark,
} from "./model";
import { KindOf } from "./KindOf";
import { firstLines, plainWords } from "./plain";
import "./runs.css";

type Post = (message: FromWebview) => void;

/** Without a price table, a cost the agent did not report shows `—`. */
const NO_PRICES = parsePrices({});

const time = (at: number) => timeOfDay(at, currentLanguage());
const timeSeconds = (at: number) => timeOfDay(at, currentLanguage(), { seconds: true });
const short = (commit: string) => commit.slice(0, 7);
const branchOf = (run: RunView) => run.base.branch || t("run.header.detached");
/** `<key>One`, `<key>Both` or `<key>All`: English says "the agent", "both agents", "all 3 agents". */
const byCount = (key: string, count: number) =>
  `${key}${count === 1 ? "One" : count === 2 ? "Both" : "All"}`;

/** Names or letters in one sentence: `a, b and c` in English, `a, b, c` in Korean. */
const listed = (items: string[]) =>
  currentLanguage() === "en"
    ? new Intl.ListFormat("en-GB", { type: "conjunction", style: "long" }).format(items)
    : items.join(", ");

/** A sentence of the catalog with a command in it set as code, as the mockups show one. */
function WithCommand({ text, command }: { text: string; command?: string | null }) {
  const at = command ? text.indexOf(command) : -1;
  if (!command || at < 0) return <>{keep(text)}</>;
  return (
    <>
      {keep(text.slice(0, at))}
      <code className="rn-command">{keep(command)}</code>
      {keep(text.slice(at + command.length))}
    </>
  );
}

function Chip({ label, tone, icon }: { label: string; tone: ChipTone; icon?: string }) {
  const glyph =
    icon ??
    (tone === "ok"
      ? "pass"
      : tone === "error"
        ? "error"
        : tone === "running"
          ? "sync"
          : tone === "warn"
            ? "warning"
            : "circle-slash");
  return (
    <span className={`rn-chip rn-${tone}`}>
      <span className={`codicon codicon-${glyph}`} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

/** A finished stage shows a check and a failed one an error mark; the others show their number. */
const STAGE_ICON: Partial<Record<StageMark, string>> = {
  done: "check",
  failed: "close",
};

/**
 * The commit the Run started from, written once for the header, the plan and the recheck line: the
 * branch's own HEAD (`base.head`), which the host's `Recheck: main is still at …` also names.
 * `base.commit` is the snapshot commit LEMON made of the folder, a hash nobody typed.
 */
const baseShort = (run: RunView) => short(run.base.head);

export interface RunHeaderProps {
  run: RunView;
  post: Post;
  host: string;
  /** Desktop's link is down (section 15.4). */
  linkDown?: boolean;
  /** Desktop's answers lack an event of this Run (section 15.5). */
  incomplete?: boolean;
}

/** `Run #7: <title>` with its chip, the started line, the six stages, `Pause Run` and `Cancel Run`. */
export function RunHeader({ run, post, host, linkDown, incomplete }: RunHeaderProps) {
  const chip = runChip(run);
  const marks = stageMarks(run);
  const paused = run.state === "paused" || run.state === "pausing";
  const open = isOpen(run);
  return (
    <header className="rn-header">
      <div className="rn-title-row">
        <span className="codicon codicon-git-merge rn-title-icon" aria-hidden="true" />
        <h1 className="rn-title">
          {t("run.header.title", {
            number: run.number,
            title: run.title.replace(/(?<!\.)[.。]$/, ""),
          })}
        </h1>
        <Chip label={t(chip.key)} tone={chip.tone} icon={chip.icon} />
        <span className="rn-spacer" />
        {open ? (
          // One group: in a narrow tab it goes under the title as a whole, never a word per line.
          <div className="rn-head-actions">
            <button
              type="button"
              className="rn-btn secondary"
              disabled={linkDown}
              onClick={() =>
                post({ type: "runAction", host, run: run.id, action: paused ? "resume" : "pause" })
              }
            >
              <span
                className={`codicon codicon-${paused ? "debug-continue" : "debug-pause"}`}
                aria-hidden="true"
              />
              <span>{t(paused ? "run.header.resume" : "run.header.pause")}</span>
            </button>
            <button
              type="button"
              className="rn-btn danger"
              disabled={linkDown}
              onClick={() => post({ type: "runAction", host, run: run.id, action: "cancel" })}
            >
              <span className="codicon codicon-debug-stop" aria-hidden="true" />
              <span>{t("run.header.cancel")}</span>
            </button>
          </div>
        ) : null}
      </div>
      <p className="rn-line">
        {keep(
          t("run.header.line", {
            time: time(run.createdAt),
            count: run.agents.length,
            branch: branchOf(run),
            commit: baseShort(run),
            task: run.task,
          }),
        )}
      </p>
      <ol className="rn-stages" aria-label={t("run.stages.label")}>
        {STAGES.map((stage, index) => (
          <li key={stage} className={`rn-stage rn-stage-${marks[stage]}`} data-mark={marks[stage]}>
            <span className="rn-stage-dot" aria-hidden="true">
              {STAGE_ICON[marks[stage]] ? (
                <span className={`codicon codicon-${STAGE_ICON[marks[stage]]}`} />
              ) : (
                index + 1
              )}
            </span>
            <span className="rn-stage-label">{t(`run.stage.${stage}`)}</span>
            <span className="rn-visually-hidden">{t(`run.stage.mark.${marks[stage]}`)}</span>
          </li>
        ))}
      </ol>
      <HostLine host={host} down={linkDown} />
      {incomplete && host !== "local" ? (
        <p className="rm-host-line rm-host-down" role="note">
          <span className="codicon codicon-warning" aria-hidden="true" />{" "}
          {t("remote.runIncomplete")}
        </p>
      ) : null}
    </header>
  );
}

/** A line of a card, of two rows at most, and the whole text for its tooltip where that is more. */
interface CardLine {
  text: string;
  whole?: string;
  /** The command the text names, set as code. */
  command?: string | null;
}

/** What the agent does now: a command by its first line, the agent's own words without Markdown. */
function doingLine(now: Coded, worktree: string): CardLine {
  const whole = tc(now);
  const text = plainWords(tc(firstLines(now)), worktree);
  return text === whole ? { text } : { text, whole };
}

/** The `Now` or `Ended` line of a card. */
function nowLine(run: RunView, agent: RunAgentView, session: Session | undefined): CardLine | null {
  if (agent.state === "verifying") {
    return {
      text: t("run.agent.nowVerifying", { command: run.verify ?? "", letter: agent.letter }),
      command: run.verify,
    };
  }
  if (agentWorking(agent)) {
    const doing = session?.now
      ? doingLine(session.now.text, agent.worktree)
      : { text: t("run.agent.nowStarting") };
    // A merge, or the repair of one, is no further try at the task.
    return agent.attempt > 1 && agent.state !== "merging" && agent.state !== "fixing"
      ? {
          ...doing,
          text: t("run.agent.nowAttempt", { number: agent.attempt, all: 3, doing: doing.text }),
        }
      : doing;
  }
  // The time its session ran, in the words of the session list and the session's header; one that
  // rests is over with the check of its result.
  const ended = session?.ended ?? session?.process?.ended ?? agent.verify?.at ?? null;
  const started = session?.started ?? null;
  if (ended !== null && started !== null && ended >= started) {
    return {
      text: t("run.agent.ended", { time: time(ended), took: elapsed(ended - started) }),
    };
  }
  return null;
}

export interface AgentCardProps {
  run: RunView;
  agent: RunAgentView;
  session?: Session;
  steps?: Step[];
  /** The price table for the token line; a cost the agent did not report is estimated from it. */
  prices?: PriceTable;
  host: string;
  post: Post;
  /** This computer's host or desktop does not answer: Cancel is off (sections 6.10 and 15.4). */
  off?: boolean;
}

/** One agent of a Run: its tool, worktree, chip, plan, `Now`, failure, steps, files and buttons. */
export function AgentCard({ run, agent, session, steps, prices, host, post, off }: AgentCardProps) {
  const chip = agentChip(agent);
  const now = nowLine(run, agent, session);
  const model = agentModel(agent, session);
  const check = worktreeCheck(run, agent);
  const working = agentWorking(agent);
  // The bar is for a plan the agent works through or finished; one it left is a sentence.
  const left = planLeft(agent, session, steps);
  const ended = ["failed", "lost", "cancelled"].includes(agent.state);
  const action = (
    kind: "cancel" | "retry" | "markDone",
  ): Extract<FromWebview, { type: "runAction" }> => ({
    type: "runAction",
    host,
    run: run.id,
    action: kind,
    agent: agent.letter,
  });
  const openSession = () => {
    if (agent.session !== null) post({ type: "select", host, session: agent.session });
  };
  return (
    <article
      className={`rn-card ${actorClass(agent.tool)}`}
      aria-label={t("run.agent.label", { tool: toolName(agent.tool), letter: agent.letter })}
    >
      <div className="rn-card-head">
        <span className={`rn-tool-icon ${toolMarkClass(agent.tool)}`} aria-hidden="true">
          {toolLetter(agent.tool)}
        </span>
        <div className="rn-card-names">
          <div>
            <strong>{toolName(agent.tool)}</strong>{" "}
            {model ? <span className="rn-model">{model}</span> : null}
          </div>
          <div className="rn-mono rn-muted">
            {t("run.agent.worktree", { letter: agent.letter, branch: agent.branch })}
          </div>
        </div>
        <span className="rn-spacer" />
        <Chip
          label={t(chip.key, { number: checkedAttempt(agent) ?? agent.attempt })}
          tone={chip.tone}
          icon={chip.icon ?? (chip.tone === "error" ? "error" : undefined)}
        />
      </div>
      <AgentSteps
        steps={cardSteps(steps, check?.at ?? null, agent.worktree)}
        plan={left ? [] : (session?.plan ?? [])}
        tool={agent.tool}
        extra={
          check
            ? [
                {
                  id: "check",
                  kind: "verify",
                  text: t(check.key, check.args),
                  provenance: "fact",
                  // worktreeCheck is only there when the check exited 0.
                  outcome: "passed",
                },
              ]
            : []
        }
      >
        {left ? <p className="rn-plan-left rn-muted">{keep(t(left.key, left.args))}</p> : null}
        {now ? (
          <p className="rn-now" title={now.whole ?? now.text}>
            <span className="rn-muted">
              {t(working ? "run.agent.now" : "run.agent.endedLabel")}
            </span>{" "}
            <span>
              <WithCommand text={now.text} command={now.command} />
            </span>
          </p>
        ) : null}
        {agent.failure ? (
          <div className="rn-banner rn-error" role="status">
            <span className="codicon codicon-error" aria-hidden="true" />
            <span>{keep(tc(agent.failure))}</span>
          </div>
        ) : null}
      </AgentSteps>
      {agent.result && (agent.result.changes?.length ?? 0) > 0 ? (
        <p className="rn-files rn-mono">
          {agent.result.changes!.map((change, index) => (
            <span key={change.path} title={change.path}>
              {index > 0 ? " · " : null}
              <span className="rn-file">{change.path.split("/").pop()}</span>{" "}
              {/* A side without lines says nothing: `+31`, not `+31 −0`. */}
              {change.added > 0 || (change.removed === 0 && !kindWord(change)) ? (
                <span className="rn-add">+{change.added}</span>
              ) : null}
              {change.added > 0 && change.removed > 0 ? " " : null}
              {change.removed > 0 ? <span className="rn-del">−{change.removed}</span> : null}
              <KindOf
                file={change}
                className="rn-kind"
                spaced={change.added > 0 || change.removed > 0}
              />
            </span>
          ))}
        </p>
      ) : agent.result ? (
        <p className="rn-files rn-muted">
          {keep(
            t("run.agent.files", {
              count: agent.result.files,
              added: agent.result.added,
              removed: agent.result.removed,
            }),
          )}
        </p>
      ) : null}
      <div className="rn-card-foot">
        <span className="rn-muted">
          <RunTokens usage={session?.usage ?? null} prices={prices ?? NO_PRICES} />
        </span>
        <span className="rn-spacer" />
        {/* The buttons move to the next line together, so Stop never stands there alone. */}
        <div className="rn-card-actions">
          <ButtonGroups>
            {agent.session !== null ? (
              <button type="button" className="rn-btn secondary" onClick={openSession}>
                {t("run.agent.openSession")}
              </button>
            ) : null}
            {working ? (
              <>
                {agent.session !== null ? (
                  <button type="button" className="rn-btn secondary" onClick={openSession}>
                    {t("run.agent.message")}
                  </button>
                ) : null}
                {agent.state === "running" ? (
                  <button
                    type="button"
                    className="rn-btn secondary"
                    onClick={() => post(action("markDone"))}
                  >
                    {t("run.agent.markDone")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="rn-btn danger"
                  disabled={off}
                  onClick={() => post(action("cancel"))}
                >
                  <span className="codicon codicon-debug-stop" aria-hidden="true" />
                  <span>{t("run.agent.stop")}</span>
                </button>
              </>
            ) : ended && isOpen(run) ? (
              <button
                type="button"
                className="rn-btn primary"
                onClick={() => post(action("retry"))}
              >
                <span className="codicon codicon-refresh" aria-hidden="true" />
                <span>{t("run.agent.retry")}</span>
              </button>
            ) : agent.state === "done" && run.merge.error && isOpen(run) ? (
              // git failed the merge, not the agent: Retry makes the merge again (section 14.4).
              <button
                type="button"
                className="rn-btn primary"
                onClick={() => post(action("retry"))}
              >
                <span className="codicon codicon-refresh" aria-hidden="true" />
                <span>{t("run.agent.retry")}</span>
              </button>
            ) : agent.state === "done" ? (
              <button
                type="button"
                className="rn-btn secondary"
                onClick={() =>
                  post({
                    type: "openTab",
                    tab: "changes",
                    host,
                    workspace: run.workspace,
                    scope: agent.session !== null ? { session: agent.session } : { run: run.id },
                  })
                }
              >
                {t("run.agent.changes")}
              </button>
            ) : null}
          </ButtonGroups>
        </div>
      </div>
    </article>
  );
}

/** What the agents did to a conflicted file, in one sentence. */
function conflictSentence(run: RunView, conflict: RunConflictView): string {
  const { path } = conflict;
  const places = conflictPlaces(conflict);
  // One side deleted the file, or it is binary, or only its kind is in conflict: there is no line to
  // show.
  if (places.length === 0 && conflict.places) {
    const kinds = (conflict.sides ?? []).map((side) => side.kind);
    const whole = kindsDiffer(conflict)
      ? "conflictKind"
      : kinds.length > 1 && kinds.every((kind) => kind === "link")
        ? "conflictLink"
        : "conflictWhole";
    return t(`run.merge.${whole}`, { path });
  }
  // Two agents are "both agents"; more of them are named.
  const many = conflict.agents.length > 2;
  const agents = listed(conflict.agents.map((letter) => agentName(run, letter)));
  const say = (key: string, args: Record<string, string | number>) =>
    many
      ? t(`run.merge.${key}Many`, { path, agents, ...args })
      : t(`run.merge.${key}`, { path, ...args });
  if (places.length > 1) return say("conflictPlaces", { count: places.length });
  const { from, to } =
    places.length === 1
      ? shownLines(places[0]!)
      : { from: conflict.lines[0], to: conflict.lines[1] };
  return to > from ? say("conflictLine", { from, to }) : say("conflictLineOne", { line: from });
}

/** Whether the sides have the file as another kind each: a link and a file, or a file and a program. */
function kindsDiffer(conflict: RunConflictView): boolean {
  const kinds = (conflict.sides ?? []).map((side) => side.kind);
  return kinds.length > 1 && kinds.every(Boolean) && new Set(kinds).size > 1;
}

/** What the file is on a side whose kind is not that of the others, and where a link leads. */
function sideKind(conflict: RunConflictView, side: ConflictSide): string | null {
  const { kind, target } = side;
  if (kind === "link" && target) return t("run.merge.kind.linkTo", { target });
  if (!kind || !kindsDiffer(conflict)) return null;
  const beside = conflict.sides.some((side) => side.kind === "program");
  return t(`run.merge.kind.${kind === "file" && beside ? "noProgram" : kind}`);
}

/** The person's ways out of one conflict (section 14.4). */
function ConflictBlock({
  run,
  conflict,
  host,
  post,
  off,
}: {
  run: RunView;
  conflict: RunConflictView;
  host: string;
  post: Post;
  off?: boolean;
}) {
  const resolve = (
    choice: Extract<FromWebview, { type: "runResolve" }>["choice"],
    agent?: string,
  ) => post({ type: "runResolve", host, run: run.id, path: conflict.path, choice, agent });
  const places = conflictPlaces(conflict);
  const shown = places.slice(0, MOST_PLACES);
  const merger = agentByLetter(run, conflict.agents[0] ?? "");
  // Two kinds of file, two links or a file one side deleted have no line to edit.
  const editable = places.length > 0;
  const editing = editable && conflict.choice === "editor";
  // The merge worktree of a Run on desktop is there: this window has no file to open.
  const elsewhere = editable && host !== "local";
  return (
    <div className="rn-conflict">
      <p>{keep(conflictSentence(run, conflict))}</p>
      <div className="rn-sides">
        {(conflict.sides ?? []).map((side, column) => {
          const tool = agentByLetter(run, side.agent)?.tool ?? "";
          // The work of agents merged before is one side: taking it takes all of theirs.
          const letters = side.agents?.length ? side.agents : [side.agent];
          const names = listed(letters.map((letter) => agentName(run, letter)));
          const kind = sideKind(conflict, side);
          return (
            <div className="rn-side" key={side.agent}>
              <div className="rn-side-head">
                <span className={`rn-tool-icon small ${toolMarkClass(tool)}`} aria-hidden="true">
                  {toolLetter(tool)}
                </span>
                <strong>
                  {letters.length > 1
                    ? names
                    : t("run.merge.side", { tool: toolName(tool), letter: side.agent })}
                </strong>
                {kind ? <span className="rn-muted rn-side-kind">{kind}</span> : null}
              </div>
              {shown.map((place, index) => {
                const part = place.sides[column];
                if (!part) return null;
                return (
                  <div className="rn-place" key={index}>
                    {places.length > 1 ? (
                      <span className="rn-muted">
                        {t("run.merge.place", { number: index + 1, total: places.length })}
                      </span>
                    ) : null}
                    <pre className="rn-code rn-side-code" data-scroll="both">
                      {part.lines.length === 0 ? (
                        <div className="rn-muted">{t("run.merge.noLines")}</div>
                      ) : (
                        part.lines.map((line, at) => (
                          <div key={at}>
                            <span className="rn-line-number">{part.from + at}</span>
                            <span className="rn-line-sign" aria-hidden="true">
                              +
                            </span>
                            {line}
                          </div>
                        ))
                      )}
                      {part.more ? (
                        <div className="rn-muted">
                          {t("run.merge.moreLines", { count: part.more })}
                        </div>
                      ) : null}
                    </pre>
                  </div>
                );
              })}
              <button
                type="button"
                className="rn-btn secondary"
                disabled={off}
                onClick={() => resolve({ agent: side.agent })}
              >
                {t("run.merge.use", { tool: names })}
              </button>
            </div>
          );
        })}
      </div>
      {places.length > shown.length ? (
        <p className="rn-muted">
          {t("run.merge.morePlaces", { count: places.length - shown.length })}
        </p>
      ) : null}
      <div className="rn-conflict-actions">
        {merger ? (
          <button
            type="button"
            className="rn-btn secondary"
            disabled={off}
            onClick={() => resolve("agent-merge", merger.letter)}
          >
            <span className="codicon codicon-git-merge" aria-hidden="true" />
            <span>
              {t(conflict.agents.length > 2 ? "run.merge.askMergeAll" : "run.merge.askMerge", {
                tool: agentName(run, merger.letter),
              })}
            </span>
          </button>
        ) : null}
        {editable ? (
          <button
            type="button"
            className="rn-btn link"
            disabled={off || elsewhere}
            onClick={() => resolve("editor")}
          >
            {t("run.merge.openEditor")}
          </button>
        ) : null}
        <span className="rn-muted">
          {elsewhere
            ? t("run.merge.editorElsewhere")
            : editing
              ? t("run.merge.editorWaiting")
              : t("run.merge.verifyAfter")}
        </span>
      </div>
    </div>
  );
}

/** The most characters of a verify command the host takes (section 14.4). */
const MOST_VERIFY = 2000;

/**
 * A Run without a verify command (section 14.4): why nothing can be applied yet, and the way on. The
 * command can be set while the agents still work.
 */
function SetVerify({ run, host, post, off }: Omit<MergeBoxProps, "events">) {
  const id = useId();
  const [command, setCommand] = useState("");
  const verify = command.trim();
  return (
    <form
      className="rn-set-verify"
      aria-labelledby={`${id}-why`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!verify || off) return;
        post({ type: "runAction", host, run: run.id, action: "setVerify", verify });
      }}
    >
      <p id={`${id}-why`}>
        <span className="codicon codicon-warning rn-warn" aria-hidden="true" />{" "}
        <strong>{t("run.verify.missing")}</strong>
      </p>
      <div className="rn-set-verify-row">
        <label>
          <span>{t("run.form.verify")}</span>
          <input
            className="rn-mono"
            value={command}
            maxLength={MOST_VERIFY}
            placeholder={t("run.verify.example")}
            aria-describedby={`${id}-hint`}
            disabled={off}
            onChange={(event) => setCommand(event.target.value)}
          />
        </label>
        <button type="submit" className="rn-btn primary" disabled={!verify || off}>
          <span className="codicon codicon-beaker" aria-hidden="true" />
          <span>{t("run.verify.set")}</span>
        </button>
      </div>
      <p className="rn-muted" id={`${id}-hint`}>
        {t("run.form.verifyHint")}
      </p>
    </form>
  );
}

/** The mark of a line of the timeline that is no step forward; every other line has a check. */
const EVENT_ICON: Record<string, string> = {
  "run.event.applyRepeated": "info",
  "run.event.verifyFailed": "error",
  "run.event.verifyStopped": "error",
  "run.event.conflict": "git-merge",
  "run.event.conflictTwo": "git-merge",
  "run.event.conflictOne": "git-merge",
  "run.event.cancelled": "circle-slash",
  "run.event.rejected": "circle-slash",
};

/** An apply that stopped is told in the words of the Run's notice. */
const isNotice = (code: string) => code.startsWith("run.notice.");

const eventIcon = (code: string) => EVENT_ICON[code] ?? (isNotice(code) ? "warning" : "pass");

/** The command a line of the timeline names. */
const eventCommand = ({ args }: Coded) => (typeof args.command === "string" ? args.command : null);

export interface MergeBoxProps {
  run: RunView;
  events: RunState["events"];
  host: string;
  post: Post;
  /** Desktop's link is down: Revert is off (section 15.4). */
  off?: boolean;
}

/** Before the merge: the plan; on a conflict: its sides; after: the timeline and the result. */
export function MergeBox({ run, events, host, post, off }: MergeBoxProps) {
  const conflicts = openConflicts(run);
  if (conflicts.length > 0 || run.merge.error) {
    const { clean, total } = mergeCounts(run);
    return (
      <section className="rn-box" aria-label={t("run.merge.title")}>
        <h2 className="rn-box-title">
          <span className="codicon codicon-git-merge" aria-hidden="true" />
          <span>{t("run.merge.title")}</span>
          <span className="rn-spacer" />
          {conflicts.length > 0 ? (
            <span className="rn-err rn-box-count">
              {keep(t("run.merge.conflicts", { count: conflicts.length }))}
            </span>
          ) : null}
        </h2>
        {/* A merge git failed has no conflict to count and merged nothing cleanly. */}
        {conflicts.length > 0 && total > 0 ? (
          <p>
            {keep(
              total === 1 && clean === 0 && conflicts.length === 1
                ? t("run.merge.singleConflict", { path: conflicts[0]!.path })
                : t("run.merge.clean", { clean, count: total }),
            )}
          </p>
        ) : null}
        {run.merge.error ? (
          <p className="rn-err">{t(`run.merge.error.${run.merge.error}`)}</p>
        ) : null}
        {conflicts.map((conflict) => (
          <ConflictBlock
            key={conflict.path}
            run={run}
            conflict={conflict}
            host={host}
            post={post}
            off={off}
          />
        ))}
      </section>
    );
  }
  if (run.merge.state === "pending" && run.state !== "approved") {
    return (
      <section className="rn-box" aria-label={t("run.merge.verifyTitle")}>
        <h2 className="rn-box-title">
          <span className="codicon codicon-git-merge" aria-hidden="true" />
          <span>{t("run.merge.verifyTitle")}</span>
        </h2>
        <p>
          {run.block === "needsVerify"
            ? t("run.merge.startsWhenVerify", { branch: branchOf(run) })
            : t(byCount("run.merge.startsWhen", run.agents.length), {
                count: run.agents.length,
                branch: branchOf(run),
              })}
        </p>
        <ul className="rn-plan-list">
          {run.agents.map((agent) => {
            const done = agent.state === "done";
            return (
              <li key={agent.letter}>
                <span
                  className={`codicon codicon-${done ? "pass" : agentWorking(agent) ? "sync" : "circle-large-outline"}`}
                  aria-hidden="true"
                />
                <span>
                  {keep(
                    t(
                      agent.state === "verifying"
                        ? "run.merge.agentTests"
                        : done
                          ? "run.merge.agentDone"
                          : agent.attempt > 1
                            ? "run.merge.agentAttempt"
                            : "run.merge.agentWorking",
                      { tool: agentName(run, agent.letter), number: agent.attempt, all: 3 },
                    ),
                  )}
                </span>
              </li>
            );
          })}
          <li>
            <span className="codicon codicon-circle-large-outline" aria-hidden="true" />
            <span>{t("run.merge.scratch", { branch: branchOf(run), commit: baseShort(run) })}</span>
          </li>
          {run.verify ? (
            <li>
              <span className="codicon codicon-circle-large-outline" aria-hidden="true" />
              <span>
                <WithCommand
                  text={t("run.merge.verifyStep", { command: run.verify })}
                  command={run.verify}
                />
              </span>
            </li>
          ) : null}
        </ul>
        {!run.verify && isOpen(run) ? (
          <SetVerify run={run} host={host} post={post} off={off} />
        ) : null}
      </section>
    );
  }
  const failed = run.verification && !run.verification.passed;
  const totals = appliedTotals(run);
  return (
    <section className="rn-box" aria-label={t("run.timeline.title")}>
      <h2 className="rn-box-title">
        <span className="codicon codicon-git-merge" aria-hidden="true" />
        <span>{t("run.timeline.title")}</span>
      </h2>
      <ol className="rn-timeline">
        {events.map((event, index) => {
          return (
            <li key={index}>
              <span
                className={`codicon codicon-${eventIcon(event.text.code)}`}
                aria-hidden="true"
              />
              <span className="rn-muted rn-time">{timeSeconds(event.at)}</span>
              <span>
                <WithCommand text={tc(event.text)} command={eventCommand(event.text)} />
              </span>
            </li>
          );
        })}
      </ol>
      {failed ? (
        <div className="rn-verify-failed">
          <pre className="rn-code rn-output" data-scroll="both">
            {run.verification!.output}
          </pre>
          <div className="rn-conflict-actions">
            {run.agents.map((agent) => (
              <button
                key={agent.letter}
                type="button"
                className="rn-btn secondary"
                disabled={off}
                onClick={() =>
                  post({
                    type: "runAction",
                    host,
                    run: run.id,
                    action: "retry",
                    agent: agent.letter,
                  })
                }
              >
                {t("run.merge.askFix", { tool: agentName(run, agent.letter) })}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {run.state === "approved" && run.applied ? (
        <div className="rn-result">
          <div className="rn-says">
            <span className="codicon codicon-pass rn-ok" aria-hidden="true" />
            <div className="rn-result-text">
              <strong>
                {t("run.result.title", { number: run.number, branch: branchOf(run) })}
              </strong>
              <div>
                {keep(
                  t("run.result.line", {
                    count: totals.files,
                    added: totals.added,
                    removed: totals.removed,
                    letters: listed(run.agents.map((a) => a.letter)),
                  }),
                )}
              </div>
            </div>
          </div>
          <span className="rn-spacer" />
          <ButtonGroups>
            <button
              type="button"
              className="rn-btn secondary"
              onClick={() =>
                post({
                  type: "openTab",
                  tab: "changes",
                  host,
                  workspace: run.workspace,
                  scope: { run: run.id },
                })
              }
            >
              {t("run.result.openChanges")}
            </button>
            <button
              type="button"
              className="rn-btn secondary"
              disabled={off}
              onClick={() => post({ type: "command", command: "lemon.revertRun" })}
            >
              <span className="codicon codicon-discard" aria-hidden="true" />
              <span>{t("run.result.revert", { number: run.number })}</span>
            </button>
          </ButtonGroups>
        </div>
      ) : null}
    </section>
  );
}

export interface RunFooterProps {
  run: RunView;
  host: string;
  post: Post;
  /** Approve was pressed in this tab: the button stays disabled, and `Open Changes` leads back. */
  pressed: boolean;
  onApprove(): void;
  onOpenChanges(): void;
  /** Desktop's link is down: Approve, Reject and Recheck are off (section 15.4). */
  off?: boolean;
}

/** What the person can do next, and why Approve is or is not available. */
export function RunFooter({
  run,
  host,
  post,
  pressed,
  onApprove,
  onOpenChanges,
  off,
}: RunFooterProps) {
  const kind = footerKind(run);
  const conflicts = openConflicts(run).length;
  const reject = (
    <button
      type="button"
      className="rn-btn secondary"
      disabled={off}
      onClick={() => post({ type: "runAction", host, run: run.id, action: "reject" })}
    >
      {t("run.footer.reject")}
    </button>
  );
  const approve = (enabled: boolean) => {
    const shortcut = keyLabel("approve");
    return (
      <button
        type="button"
        className="rn-btn primary"
        disabled={!enabled || pressed || off}
        title={shortcut ? t("run.footer.approveKey", { key: shortcut }) : undefined}
        onClick={onApprove}
      >
        <span className="codicon codicon-check" aria-hidden="true" />
        <span>{t("run.footer.approve")}</span>
      </button>
    );
  };
  let message: string;
  // What the message leads to, said beside it in the quieter color.
  let after = "";
  let buttons: ReactNode;
  switch (kind) {
    case "conflict":
      // Without an open conflict git failed the merge: the merge box says so and how to go on.
      message =
        conflicts > 0
          ? t("run.footer.conflict", { count: conflicts })
          : t(byCount("run.footer.running", run.agents.length), { count: run.agents.length });
      if (conflicts > 0) after = t("run.footer.conflictThen");
      buttons = (
        <>
          {reject}
          {approve(false)}
        </>
      );
      break;
    case "needsVerify":
      message = t("run.footer.needsVerify");
      buttons = (
        <>
          {reject}
          {approve(false)}
        </>
      );
      break;
    case "blocked":
      message = t(run.block === "verifyFailed" ? "run.footer.verifyFailed" : "run.footer.failed");
      buttons = (
        <>
          {reject}
          {approve(false)}
        </>
      );
      break;
    case "verified":
      message = pressed
        ? t("run.footer.opened")
        : t(byCount("run.footer.verified", run.agents.length), {
            count: run.agents.length,
            branch: branchOf(run),
          });
      buttons = (
        <>
          {reject}
          {/* The Changes tab the press opened may be closed again: this is the way back to it. */}
          {pressed ? (
            <button type="button" className="rn-btn secondary" onClick={onOpenChanges}>
              {t("run.result.openChanges")}
            </button>
          ) : null}
          {approve(true)}
        </>
      );
      break;
    case "stale":
      // The notice of an apply that stopped says itself what is written.
      message = t(isNotice(run.notice?.code ?? "") ? "run.footer.staleOnly" : "run.footer.stale", {
        branch: branchOf(run),
        paths: (run.stalePaths ?? []).join(", "),
      });
      buttons = (
        <>
          {reject}
          <button
            type="button"
            className="rn-btn primary"
            disabled={off}
            onClick={() => post({ type: "runAction", host, run: run.id, action: "recheck" })}
          >
            <span className="codicon codicon-refresh" aria-hidden="true" />
            <span>{t("run.footer.recheck")}</span>
          </button>
        </>
      );
      break;
    case "applying":
      message = t("run.footer.applying");
      buttons = approve(false);
      break;
    case "applied":
      message = t("run.footer.applied", {
        time: timeSeconds(run.applied?.at ?? run.updatedAt),
      });
      buttons = (
        <button
          type="button"
          className="rn-btn secondary"
          onClick={() => post({ type: "command", command: "workbench.action.closeActiveEditor" })}
        >
          {t("run.footer.close")}
        </button>
      );
      break;
    case "ended":
      message =
        run.state === "superseded"
          ? t("run.footer.superseded")
          : run.state === "cancelling"
            ? t("run.footer.cancelling")
            : run.state === "cancelled"
              ? t(couldNotStart(run) ? "run.footer.notStarted" : "run.footer.cancelled")
              : t("run.footer.rejected");
      buttons =
        run.state === "superseded" && run.successor ? (
          <button
            type="button"
            className="rn-btn primary"
            onClick={() =>
              post({
                type: "openTab",
                tab: "run",
                host,
                workspace: run.workspace,
                run: run.successor!,
              })
            }
          >
            {t("run.footer.openSuccessor")}
          </button>
        ) : (
          <button
            type="button"
            className="rn-btn secondary"
            onClick={() => post({ type: "command", command: "workbench.action.closeActiveEditor" })}
          >
            {t("run.footer.close")}
          </button>
        );
      break;
    default:
      message = run.verify
        ? t(byCount("run.footer.running", run.agents.length), { count: run.agents.length })
        : t("run.footer.needsVerify");
      buttons = (
        <>
          {reject}
          {approve(false)}
        </>
      );
  }
  return (
    <footer className="rn-footer">
      <span className="rn-says">
        {kind === "conflict" || kind === "blocked" || kind === "stale" ? (
          <span
            className={`codicon codicon-${kind === "stale" ? "warning" : "git-merge"} rn-err`}
            aria-hidden="true"
          />
        ) : kind === "needsVerify" ? (
          <span className="codicon codicon-warning rn-warn" aria-hidden="true" />
        ) : null}
        <span className={kind === "conflict" || kind === "blocked" ? "rn-err-text" : "rn-muted"}>
          {keep(message)}
        </span>
      </span>
      {after ? <span className="rn-muted">{after}</span> : null}
      {run.notice ? <span className="rn-notice">{keep(tc(run.notice))}</span> : null}
      <span className="rn-spacer" />
      {/* One group: in a narrow tab it takes a line of its own, never a word per line. */}
      <div className="rn-footer-actions">{buttons}</div>
    </footer>
  );
}

/**
 * The state kept across reloads: the Run and host the tab shows (the extension's serializer
 * reopens the tab from them) and which Run's Approve was pressed.
 */
interface Kept {
  run?: string;
  host?: string;
  pressed?: string;
}

/**
 * The rev of the newest `state` message (section 5.5). The page receives only the state, so it reads
 * the rev here; this listener is in place before the App's own, so a render already sees the rev
 * of the state it shows.
 */
let newestRev: number | undefined;
if (typeof window !== "undefined") {
  window.addEventListener("message", (event: MessageEvent) => {
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null) return;
    const message = data as { type?: unknown; rev?: unknown };
    if (message.type === "state" && typeof message.rev === "number") newestRev = message.rev;
  });
}

export function RunPage({ state, api, subscribe }: PageProps<RunState>) {
  const run = viewOf(state);
  const kept = (api.getState() as Kept | undefined) ?? {};
  const [pressed, setPressed] = useState(kept.pressed === run.id);
  const post: Post = (message) => api.postMessage(message);
  const off = state.linkDown === true || hostDown(state.reach);
  const canApprove = footerKind(run) === "verified" && !pressed && !off;
  useEffect(() => {
    const now = (api.getState() as Kept | undefined) ?? {};
    if (now.run !== run.id || now.host !== state.host) {
      api.setState({ ...now, run: run.id, host: state.host } satisfies Kept);
    }
  }, [api, run.id, state.host]);
  const onOpenChanges = () =>
    post({
      type: "openTab",
      tab: "changes",
      host: state.host,
      workspace: run.workspace,
      scope: { run: run.id },
    });
  const onApprove = () => {
    if (!canApprove) return;
    setPressed(true);
    const now = (api.getState() as Kept | undefined) ?? {};
    api.setState({ ...now, run: run.id, host: state.host, pressed: run.id } satisfies Kept);
    onOpenChanges();
  };
  useEffect(() =>
    subscribe((signal) => {
      if (signal.type !== "key" || off) return;
      if (signal.command === "approve") onApprove();
      if (signal.command === "pause" && isOpen(run)) {
        const paused = run.state === "paused" || run.state === "pausing";
        post({
          type: "runAction",
          host: state.host,
          run: run.id,
          action: paused ? "resume" : "pause",
        });
      }
    }),
  );
  // Each frame names the state it shows once it is painted (`rendered`, section 5.5), so a test or
  // a screenshot waits for that frame instead of a fixed time. Without a state rev there is no
  // frame to name. The acknowledgement comes after the browser composited the frame: a callback of
  // the first animation frame runs before Chromium paints that frame, so a screenshot taken at once
  // would show the previous buffer; the second frame starts only after the first was composited.
  // Fonts the frame needed (the codicon font on a new page) load after its layout: when some are
  // still loading, the frame is acknowledged one frame after they are (as the session page does).
  const rev = newestRev;
  useEffect(() => {
    if (rev === undefined) return;
    let frame = 0;
    let cancelled = false;
    const acknowledge = () => post({ type: "rendered", last: 0, at: Date.now(), rev });
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const fonts = typeof document === "undefined" ? undefined : document.fonts;
        if (!fonts || fonts.status === "loaded") {
          acknowledge();
          return;
        }
        void fonts.ready.then(() => {
          if (!cancelled) frame = requestAnimationFrame(acknowledge);
        });
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  });
  const sessions = new Map(state.sessions.map((s) => [s.id, s]));
  return (
    <div className="rn-root">
      <HostNotice reach={state.reach} now={state.now} post={post} />
      <RunHeader
        run={run}
        post={post}
        host={state.host}
        linkDown={off}
        incomplete={state.incomplete}
      />
      <main className="rn-main" data-scroll>
        <div className="rn-cards">
          {run.agents.map((agent) => (
            <AgentCard
              key={agent.letter}
              run={run}
              agent={agent}
              session={agent.session !== null ? sessions.get(agent.session) : undefined}
              steps={agent.session !== null ? state.steps[agent.session] : undefined}
              prices={{ source: "", ...state.prices }}
              host={state.host}
              post={post}
              off={off}
            />
          ))}
        </div>
        <MergeBox run={run} events={state.events} host={state.host} post={post} off={off} />
      </main>
      <RunFooter
        run={run}
        host={state.host}
        post={post}
        pressed={pressed}
        onApprove={onApprove}
        onOpenChanges={onOpenChanges}
        off={off}
      />
    </div>
  );
}
