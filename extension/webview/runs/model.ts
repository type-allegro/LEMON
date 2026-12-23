// What the Run tab derives from a Run (docs/extension.md section 14.7): the state chips, the six
// stages, the agent card lines and the footer. Pure functions of the state, so each is tested
// without rendering.
import type {
  CodeRun,
  CodeRunAgent,
  CodeRunFileChange,
  CodeRunSide,
} from "../../src/shared/coderun";
import type { RunState } from "../../src/shared/messages";
import type { Session } from "../../src/shared/journal";
import type { Step } from "../../src/shared/session";
import { t, tc } from "../l10n";
import { planLeft as leftOpen } from "../steps/StepList";
import { firstLine, plainWords } from "./plain";

/** One changed file of an agent's result or of the merged tree. */
export type RunFileChange = CodeRunFileChange;

/** A Run as `coderun.show` returns it (host/src/coderun/model.rs, `view`). */
export type RunView = CodeRun;
export type RunAgentView = CodeRunAgent;
export type RunConflictView = CodeRun["merge"]["conflicts"][number];

/** One side of a conflict: the agent letter and its lines between the markers. */
export type ConflictSide = CodeRunSide;

/**
 * The state the Run tab receives: the Run and the price table of `media/prices.json` with
 * `lemon.prices` merged in, for the token line of each agent card (section 17.3).
 */
export type RunTabState = RunState;

export function viewOf(state: RunState): RunView {
  return state.run;
}

/** The tool names of section 14.7 (`Codex`, `Claude Code`): product names, not translated. */
export function toolName(tool: string): string {
  return tool === "codex" ? "Codex" : "Claude Code";
}

/**
 * An agent in a sentence: its tool, with its letter where another agent of the Run has the same tool
 * (`Claude Code a`), as the host's sentences name it.
 */
export function agentName(run: RunView, letter: string): string {
  const agent = run.agents.find((a) => a.letter === letter);
  const tool = toolName(agent?.tool ?? "");
  const shared = run.agents.filter((a) => a.tool === agent?.tool).length > 1;
  return shared ? `${tool} ${letter}` : tool;
}

export function toolLetter(tool: string): string {
  return tool === "codex" ? "X" : "C";
}

/**
 * The classes of a tool's mark: the same colored letter the session list draws (`mark` with the
 * actor's color), so a Run card's C and X carry the tool's color as everywhere else.
 */
export function toolMarkClass(tool: string): string {
  return `mark ${actorClass(tool)}`;
}

/** The class that gives an element the agent's own color as `--actor` (webview.css). */
export function actorClass(tool: string): string {
  return `actor-${tool === "codex" ? "codex" : "claude-code"}`;
}

export type ChipTone = "running" | "ok" | "error" | "warn" | "muted";

/** The header chip: its catalog key and tone; `icon` where the tone's own says less than is known. */
export function runChip(run: RunView): { key: string; tone: ChipTone; icon?: string } {
  if (run.stale && run.state === "verified") return { key: "run.chip.stale", tone: "warn" };
  switch (run.state) {
    case "blocked":
      switch (run.block) {
        case "mergeConflict":
          return { key: "run.chip.blockedConflict", tone: "error", icon: "git-merge" };
        case "verifyFailed":
          return { key: "run.chip.blockedVerify", tone: "error" };
        case "missingCounterpart":
          return { key: "run.chip.blockedMissing", tone: "error" };
        case "needsVerify":
          return { key: "run.chip.needsVerify", tone: "warn", icon: "beaker" };
        default:
          return { key: "run.chip.blockedFailed", tone: "error" };
      }
    case "verified":
      return { key: "run.chip.verified", tone: "ok" };
    case "applying":
      return { key: "run.chip.applying", tone: "running" };
    case "approved":
      return { key: "run.chip.applied", tone: "ok" };
    case "rejected":
      return { key: "run.chip.rejected", tone: "muted" };
    case "cancelling":
      return { key: "run.chip.cancelling", tone: "warn" };
    case "cancelled":
      return couldNotStart(run)
        ? { key: "run.chip.notStarted", tone: "error" }
        : { key: "run.chip.cancelled", tone: "muted" };
    case "superseded":
      return { key: "run.chip.superseded", tone: "muted" };
    case "interrupted":
      return { key: "run.chip.interrupted", tone: "warn" };
    case "paused":
      return { key: "run.chip.paused", tone: "warn" };
    case "pausing":
      return { key: "run.chip.pausing", tone: "warn" };
    default:
      return { key: "run.chip.running", tone: "running" };
  }
}

/** Whether LEMON's check of the agent's worktree ran and passed. */
const checked = (agent: RunAgentView) => agent.verify?.exitCode === 0;

/**
 * The attempt whose work LEMON checked, when it was not the first one. A merge the agent was asked
 * for is an attempt too, after that check: `agent.attempt` counts it, and says nothing of the check.
 */
export function checkedAttempt(agent: RunAgentView): number | null {
  const attempt = agent.verify?.attempt ?? 1;
  return attempt > 1 ? attempt : null;
}

/** The chip of an agent card; `icon` where the tone's own would say more than is known. */
export function agentChip(agent: RunAgentView): { key: string; tone: ChipTone; icon?: string } {
  switch (agent.state) {
    case "queued":
      return { key: "run.agent.chip.queued", tone: "muted" };
    case "verifying":
      return { key: "run.agent.chip.verifying", tone: "running" };
    case "done":
      // No check ran, such as in a Run without a verify command: nothing says that it passed.
      if (!checked(agent))
        return { key: "run.agent.chip.doneUnchecked", tone: "muted", icon: "check" };
      return checkedAttempt(agent) !== null
        ? { key: "run.agent.chip.doneAttempt", tone: "ok" }
        : { key: "run.agent.chip.done", tone: "ok" };
    case "failed":
      return { key: "run.agent.chip.failed", tone: "error" };
    case "lost":
      return { key: "run.agent.chip.lost", tone: "warn" };
    case "paused":
      return { key: "run.agent.chip.paused", tone: "warn" };
    case "stopping":
      return { key: "run.agent.chip.stopping", tone: "warn" };
    case "cancelled":
      return { key: "run.agent.chip.cancelled", tone: "muted" };
    case "merging":
      return { key: "run.agent.chip.merging", tone: "running" };
    case "fixing":
      return { key: "run.agent.chip.fixing", tone: "running" };
    default:
      return agent.failure && agent.attempt > 1
        ? { key: "run.agent.chip.retrying", tone: "error" }
        : { key: "run.agent.chip.running", tone: "running" };
  }
}

/** Whether the agent's process is at work (its card offers `Message` and `Stop`). */
export function agentWorking(agent: RunAgentView): boolean {
  return ["queued", "running", "verifying", "merging", "fixing", "paused", "stopping"].includes(
    agent.state,
  );
}

export const STAGES = ["work", "merge", "verify", "approve", "recheck", "apply"] as const;
export type Stage = (typeof STAGES)[number];
export type StageMark = "done" | "current" | "failed" | "pending";

/** Each stage's mark: done before the Run's stage, failed where it is blocked, pending after. */
export function stageMarks(run: RunView): Record<Stage, StageMark> {
  const marks = {} as Record<Stage, StageMark>;
  if (run.state === "approved") {
    for (const stage of STAGES) marks[stage] = "done";
    return marks;
  }
  const current = STAGES.indexOf(run.stage);
  // A Run that waits for its verify command failed nothing: its work waits at the check.
  const failedStage: Stage | null =
    run.state !== "blocked" || run.block === "needsVerify"
      ? null
      : run.block === "mergeConflict"
        ? "merge"
        : run.block === "verifyFailed"
          ? "verify"
          : "work";
  STAGES.forEach((stage, index) => {
    if (stage === failedStage) marks[stage] = "failed";
    else if (index < current) marks[stage] = "done";
    else if (index === current) marks[stage] = failedStage ? "pending" : "current";
    else marks[stage] = "pending";
  });
  if (run.stale && run.state === "verified") marks.recheck = "failed";
  return marks;
}

/** Whether the Run is over: nothing runs and nothing more can be approved. */
export function isFinal(run: RunView): boolean {
  return ["approved", "rejected", "cancelled", "superseded"].includes(run.state);
}

/**
 * Whether LEMON ended the Run because it could not make its base: the start had been answered by
 * then, so the reason stands on the page (section 14.2).
 */
export function couldNotStart(run: RunView): boolean {
  return run.state === "cancelled" && run.base.commit === "" && run.notice !== null;
}

/** Whether a Run can still be paused, cancelled or rejected. */
export function isOpen(run: RunView): boolean {
  return !isFinal(run) && run.state !== "applying" && run.state !== "cancelling";
}

export type FooterKind =
  | "running"
  | "needsVerify"
  | "conflict"
  | "blocked"
  | "verified"
  | "stale"
  | "applying"
  | "applied"
  | "ended";

export function footerKind(run: RunView): FooterKind {
  if (run.state === "approved") return "applied";
  if (run.state === "applying") return "applying";
  if (isFinal(run) || run.state === "cancelling") return "ended";
  if (run.stale) return "stale";
  if (run.state === "verified") return "verified";
  if (run.state === "blocked" && run.block === "mergeConflict") return "conflict";
  if (run.state === "blocked" && run.block === "needsVerify") return "needsVerify";
  if (run.state === "blocked") return "blocked";
  return "running";
}

/** The conflicts the person still has to settle. */
export function openConflicts(run: RunView): RunConflictView[] {
  if (run.merge.state !== "conflict" && run.merge.state !== "resolving") return [];
  return run.merge.conflicts.filter(
    (c) => c.choice === null || (c.choice === "editor" && !c.resolved),
  );
}

/** The most places of a conflict the page shows; the sentence counts them all. */
export const MOST_PLACES = 5;

/** One place of a conflict as the page shows it: each side with the number of its first line. */
export interface ConflictPlace {
  sides: (ConflictSide & { from: number })[];
}

const sizeOf = (side: ConflictSide) => side.lines.length + (side.more ?? 0);

/**
 * Every place of a conflict. The host counts lines in the merged file with its markers in it, so a
 * side's own number leaves out what the places before it have beside that side: their markers and
 * the lines of the other side.
 */
export function conflictPlaces(conflict: RunConflictView): ConflictPlace[] {
  const places =
    conflict.places ??
    (conflict.sides.some((side) => side.lines.length > 0)
      ? [{ lines: conflict.lines, sides: conflict.sides }]
      : []);
  const beside: number[] = [];
  return places.map((place) => ({
    sides: place.sides.map((side, index) => {
      const from = place.lines[0] - (beside[index] ?? 0);
      beside[index] = (beside[index] ?? 0) + place.lines[1] - place.lines[0] + 1 - sizeOf(side);
      return { ...side, from };
    }),
  }));
}

/**
 * The lines the sentence of a conflict with one place names: those its sides show, from the first
 * line to the end of the longer side.
 */
export function shownLines(place: ConflictPlace): { from: number; to: number } {
  const from = place.sides[0]?.from ?? 0;
  return { from, to: from + Math.max(1, ...place.sides.map(sizeOf)) - 1 };
}

/**
 * What a card says of the plan of an agent that ended without finishing it, or was done after the
 * plan's last change (`leftOpen`, also while LEMON checks its work); null for no such plan.
 */
export function planLeft(
  agent: RunAgentView,
  session: Session | undefined,
  steps: readonly Step[] = [],
): { key: string; args: Record<string, number> } | null {
  const plan = session?.plan ?? [];
  const done = plan.filter((item) => item.status === "completed").length;
  if (plan.length === 0 || done === plan.length) return null;
  if (agentWorking(agent) && !leftOpen(steps)) return null;
  return done > 0
    ? { key: "run.agent.planLeft", args: { done, total: plan.length } }
    : { key: "run.agent.planUnmarked", args: { count: plan.length } };
}

/**
 * The session's steps an agent card hands to AgentSteps, which collapses superseded ones and keeps
 * the newest. `checkedAt` is when LEMON's check of the agent's worktree passed (`worktreeCheck`):
 * the card then lists that check as its newest line, so a `Not verified` inference the session
 * stored before it is answered and left out.
 */
export function cardSteps(
  steps: Step[] | undefined,
  checkedAt: number | null = null,
  worktree = "",
): Step[] {
  return (steps ?? [])
    .filter(
      (step) =>
        !(checkedAt !== null && step.source === "rule:unverified" && step.at <= checkedAt) &&
        !echoesKind(step),
    )
    .map((step) => inOneLine(step, worktree));
}

/** A step in the plain words of one line: an agent's reply is Markdown, a command can be a script. */
function inOneLine(step: Step, worktree: string): Step {
  const line = (text: string) => plainWords(text, worktree);
  const { textCode } = step;
  return {
    ...step,
    text: line(step.text),
    textCode: textCode && {
      ...textCode,
      args: Object.fromEntries(
        Object.entries(textCode.args).map(([key, value]) => [
          key,
          typeof value !== "string" ? value : key === "command" ? firstLine(value) : line(value),
        ]),
      ),
      text: line(textCode.text),
    },
  };
}

/** The words of a step without case or the punctuation around them. */
const bare = (text: string) => text.replace(/^[\s.!:·-]+|[\s.!:·-]+$/g, "").toLowerCase();

/**
 * A step whose whole text is its own kind (`DONE Done.`, `완료 Done.`) says nothing the label does not: the card
 * leaves it out, as the agent's closing "Done." is already the card's chip.
 */
function echoesKind(step: Step): boolean {
  const text = bare(step.textCode ? tc(step.textCode) : step.text);
  // The agent writes in its own words (`Done.`) whatever the person's language: its word for the
  // kind counts as the label too, so a Korean card does not read `완료 Done.`.
  return text.length > 0 && (text === bare(t(`steps.kind.${step.kind}`)) || text === step.kind);
}

/**
 * The model in a card's header (section 14.7, `<Tool> <model>`): the one the session reports, as
 * the session window shows it, else the one the Run asked for; null when none is known.
 */
export function agentModel(agent: RunAgentView, session: Session | undefined): string | null {
  return session?.model || session?.process?.model || agent.model || null;
}

/**
 * LEMON's check of a done agent's worktree (section 14.4): the verify command ran after the agent's
 * last edit and passed. The card states it as a fact, as the `Done, checks passed` chip does; null
 * while the agent works or when its check did not pass.
 */
export function worktreeCheck(
  run: RunView,
  agent: RunAgentView,
): { key: string; args: Record<string, string | number>; at: number } | null {
  const verify = agent.verify;
  if (agent.state !== "done" || !verify || verify.exitCode !== 0 || !run.verify) return null;
  const counted = verify.passed !== null && verify.passed > 0;
  const again = checkedAttempt(agent);
  const key = `run.agent.check${counted ? "Count" : ""}${again !== null ? "Attempt" : ""}`;
  return {
    key,
    args: {
      command: run.verify,
      ...(counted ? { passed: verify.passed!, total: verify.passed! + (verify.failed ?? 0) } : {}),
      ...(again !== null ? { number: again } : {}),
    },
    at: verify.at,
  };
}

/** The agent of a letter. */
export function agentByLetter(run: RunView, letter: string): RunAgentView | undefined {
  return run.agents.find((a) => a.letter === letter);
}

/** The total of the Run's files once applied: `4 files, +65 −13` of the merged tree. */
export function appliedTotals(run: RunView): { files: number; added: number; removed: number } {
  const files = new Set(run.applied?.files ?? []);
  let added = 0;
  let removed = 0;
  for (const change of run.merge.changes ?? []) {
    if (!files.has(change.path)) continue;
    added += change.added;
    removed += change.removed;
  }
  return { files: files.size, added, removed };
}

/** `3 of 4 files merged cleanly`: the files the agents changed together, and the clean ones. */
export function mergeCounts(run: RunView): { clean: number; total: number } {
  const paths = new Set(run.agents.flatMap((a) => (a.result?.changes ?? []).map((c) => c.path)));
  const conflicted = new Set(run.merge.conflicts.map((c) => c.path));
  return { clean: [...paths].filter((p) => !conflicted.has(p)).length, total: paths.size };
}
