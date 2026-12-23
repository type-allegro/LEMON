// The CodeLens and the Why card of attributed blocks with their confidence (docs/extension.md
// sections 6.9 and 18). Everything that makes text is pure and takes the localizer (section 6.13);
// `registerCodeLens` hands the extension's own localizer to ./editor.ts.
import * as vscode from "vscode";
import type { AttributedRange } from "./blame";
import { LOCAL_HOST } from "./diff";
import type { DiffTarget, WhyTarget } from "./editor";
import { notify } from "./notify";
import type { EpisodeDetail } from "./window/episodeDetails";
import type { Lemon } from "./extension";
import {
  type Localizer,
  actorLabel,
  ageLabel,
  byCommandLabel,
  clip,
  confidenceMark,
  confidenceName,
  titleWords,
  verifyLabel,
} from "./format";
import type { Actor, Confidence, Decision, Episode, Session } from "./shared/journal";
import type { Step } from "./shared/session";
import { editStep, saidEditStep } from "./shared/editStep";
import { plainLine } from "./window/plainLine";

/**
 * A range that an event wrote: the four fields a lens and a card need are there. `episode` is
 * null for an event of the session before its first instruction (section 22.2).
 */
export type EventRange = AttributedRange & {
  event: number;
  session: number;
  actor: Actor;
  at: number;
};

export function isEventRange(range: AttributedRange): range is EventRange {
  return (
    range.event !== null && range.session !== null && range.actor !== null && range.at !== null
  );
}

/** What opens the session that wrote lines where the edit is, in its episode (section 6.4). */
function openWriter(
  session: number,
  event: number | null,
  host = LOCAL_HOST,
): { command: string; arguments: unknown[] } {
  return {
    command: "lemon.openSessionWindow",
    arguments: [{ selection: { host, session }, ...(event === null ? {} : { target: { event } }) }],
  };
}

/** The host of a file of desktop, for a command; a file of this computer names none. */
const hostArg = (host: string | undefined): { host?: string } =>
  host === undefined || host === LOCAL_HOST ? {} : { host };

/** Lines one lens speaks for: one writer, one confidence, no gap between its ranges. */
export interface LensBlock {
  start: number;
  end: number;
  /** The session that wrote the lines; null for lines changed outside LEMON's view. */
  session: number | null;
  /** The episode that wrote the lines; null outside LEMON's view or before the first instruction. */
  episode: number | null;
  actor: Actor | null;
  /** The newest event of the block. */
  event: number | null;
  at: number | null;
  confidence: Confidence | null;
  unattributed: boolean;
  ranges: AttributedRange[];
}

/**
 * Lines between two blocks of one writer that one lens still speaks for (section 6.9): a lens sits
 * above the first block, so neighbours a few lines apart share it instead of covering the code
 * with a lens every two or three lines.
 */
export const LENS_GAP = 3;

/** `exact`, `likely 82`, `command` and so on: blocks of different confidence stay apart. */
function kindOf(range: AttributedRange): string {
  const c = range.confidence;
  return range.unattributed ? "unattributed" : c ? `${c.level} ${c.percent ?? ""}` : "";
}

/**
 * The blocks a lens each speaks for: the ranges of one session, episode, writer and confidence
 * that follow each other with at most `LENS_GAP` lines between, in one block that starts at the
 * first range and names the newest edit among them. Another writer's lines between, or a change of
 * confidence, start a new block.
 */
export function blocksOf(ranges: readonly AttributedRange[]): LensBlock[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const blocks: LensBlock[] = [];
  for (const r of sorted) {
    const last = blocks[blocks.length - 1];
    const kind = kindOf(r);
    if (
      last &&
      last.session === r.session &&
      last.episode === r.episode &&
      last.actor === r.actor &&
      last.unattributed === r.unattributed &&
      kindOf(last.ranges[0] as AttributedRange) === kind &&
      r.start <= last.end + 1 + LENS_GAP
    ) {
      last.end = Math.max(last.end, r.end);
      last.ranges.push(r);
      if (r.at !== null && (last.at === null || r.at >= last.at)) {
        last.at = r.at;
        last.event = r.event;
        last.confidence = r.confidence;
      }
    } else {
      blocks.push({
        start: r.start,
        end: r.end,
        session: r.session,
        episode: r.episode,
        actor: r.actor,
        event: r.event,
        at: r.at,
        confidence: r.confidence,
        unattributed: r.unattributed,
        ranges: [r],
      });
    }
  }
  return blocks;
}

/**
 * At most one lens row per four source lines, even when adjacent blocks have different writers.
 * The skipped blocks keep their precise hover cards and gutter markers. A block `keep` names (the
 * lines an agent is editing now, section 6.8) always has its row, and the rows of its neighbours
 * within `LENS_GAP` lines give way to it: the one row of those lines is the one that says
 * `Editing`.
 */
export function spacedBlocks(
  blocks: readonly LensBlock[],
  keep: (block: LensBlock) => boolean = () => false,
): LensBlock[] {
  const pinned = blocks.filter(keep);
  const shown: LensBlock[] = [];
  for (const block of blocks) {
    if (pinned.includes(block)) {
      shown.push(block);
      continue;
    }
    const previous = shown.at(-1);
    if (
      (!previous || block.start - previous.start > LENS_GAP) &&
      !pinned.some((p) => Math.abs(p.start - block.start) <= LENS_GAP)
    )
      shown.push(block);
  }
  return shown;
}

/**
 * The lens rows of a block in the order the editor shows them: the actions first and the sentence
 * last, so that a narrow editor cuts the end of the sentence and never the actions (N4-P2-38).
 */
export function orderedLenses(lenses: readonly vscode.CodeLens[]): vscode.CodeLens[] {
  return [...lenses.slice(1), ...lenses.slice(0, 1)];
}

/**
 * The edit Follow highlights in a document (section 6.8), and the file's own path while its session
 * runs (shared/running.ts): once it does not, the row stays and says `Editing` no more.
 */
export interface EditingNow {
  event: number;
  path: string | null;
}

const editing = new Map<string, EditingNow>();
const editingChanged = new vscode.EventEmitter<void>();

/** Fires when a followed edit starts or stops being the one an agent is editing now. */
export const onDidChangeEditingNow: vscode.Event<void> = editingChanged.event;

/** The edit that is followed in the document with this URI, until its highlight ends. */
export function editingNowOf(uri: string): EditingNow | undefined {
  return editing.get(uri);
}

/** Follow (./follow.ts) says which edit it highlights in a document, or `undefined` when none. */
export function setEditingNow(uri: string, value: EditingNow | undefined): void {
  const before = editing.get(uri);
  if (value) editing.set(uri, value);
  else editing.delete(uri);
  if (before?.event !== value?.event || before?.path !== value?.path) editingChanged.fire();
}

export function commandLink(command: string, ...args: unknown[]): string {
  return `command:${command}?${encodeURIComponent(JSON.stringify(args))}`;
}

const MD_SPECIAL = /[\\`*_{}[\]()#+\-.!|<>~&]/g;

/** Make untrusted text safe to place in Markdown on one line. */
export function escapeMd(text: string): string {
  return text.replace(/\s+/g, " ").replace(MD_SPECIAL, (c) => "\\" + c);
}

/** Text for a Markdown code span: one line, cut, with no backtick that could end the span. */
function codeSpan(text: string, max: number): string {
  return clip(text, max).replaceAll("`", "'");
}

/** The command a `command` confidence names, when its reason holds the command line itself. */
export function commandOf(confidence: Confidence | null | undefined): string | undefined {
  if (confidence?.level !== "command") return undefined;
  const command = confidence.reason.args["command"];
  return confidence.reason.code === "confidence.command.line" && typeof command === "string"
    ? command
    : undefined;
}

/** The step an edit belongs to: its place among the episode's steps and its words. */
export interface LensStep {
  number: number;
  /** The words the lens shows, cut to STEP_TEXT_MAX. */
  text: string;
  /** The whole sentence, which the lens's tooltip says. */
  full?: string;
}

/** The longest step sentence a lens shows (section 6.9). */
export const STEP_TEXT_MAX = 40;

/**
 * The step of edit `event` made at `at`: the plan step the agent was on (shared/editStep.ts, the
 * same one a row of Changes names), cut to the lens's width. `undefined` when the episode's steps
 * do not tell.
 */
export function stepOf(
  steps: readonly Step[],
  episode: number | null,
  event: number | null,
  at: number | null,
  l: Localizer,
): LensStep | undefined {
  const found = editStep(steps, { episode, event, at }, (step) =>
    step.textCode ? l.coded(step.textCode) : step.text,
  );
  if (!found) return undefined;
  const text = clip(found.text, STEP_TEXT_MAX);
  // The whole sentence is kept only when the lens had to cut it: the tooltip says it.
  return { number: found.number, text, ...(text === found.text ? {} : { full: found.text }) };
}

export interface LensContext {
  uri: vscode.Uri;
  /** The host that holds the file: `local` when left out. */
  host?: string | undefined;
  workspace: string;
  path: string;
  episode: Episode | undefined;
  /** The tool of the session that wrote the lines, which names an external one (section 3.1). */
  tool?: string | undefined;
  now: number;
  lineCount: number;
  l: Localizer;
  /** The command that made the block's latest edit, when the host found it after a command. */
  via?: string | undefined;
  /** The step of the block's latest edit, when the episode's steps are known. */
  step?: LensStep | undefined;
  /**
   * The path of the file an agent is editing in these lines now (the followed edit, section 6.8):
   * the row says `Editing <path>` when no command or step says more, and no second row is made.
   */
  editing?: string | undefined;
  /** What the Diff lens passes to `lemon.showDiff` when the edit is known by its stored version. */
  diffArgs?: unknown[] | undefined;
}

/**
 * What `lemon.revertEdit` takes: the workspace and the edit event, with the host for a file of
 * desktop. The command opens the Revert preview of that edit (section 13.5) and applies nothing.
 */
export function revertTarget(
  workspace: string,
  event: number,
  path: string,
  host?: string,
): { host?: string; workspace: string; event: number; path: string } {
  return { ...hostArg(host), workspace, event, path };
}

/** The command that opens the change outside LEMON's view (the Diff lens of Unattributed lines). */
export const SHOW_OUTSIDE = "lemon.showOutsideChange";

/**
 * The lenses of one block. Attributed: `● <Tool> · #<n> · <age> · [Likely 82%] · <verification> ·
 * [step <k>: <step> | by <command> | Editing <path>]`, Why?, Diff, Revert this edit (the revert preview of that
 * edit, section 13.5: it applies nothing). Unattributed: `Unattributed · changed outside LEMON's view`
 * and Diff.
 */
export function lensesFor(block: LensBlock, context: LensContext): vscode.CodeLens[] {
  const { l } = context;
  const line = Math.max(0, Math.min(block.start - 1, context.lineCount - 1));
  const range = new vscode.Range(line, 0, line, 0);
  if (block.unattributed || block.session === null || block.actor === null || block.at === null) {
    const target =
      block.event !== null
        ? {
            command: "lemon.showDiff",
            arguments: [
              {
                ...hostArg(context.host),
                workspace: context.workspace,
                event: block.event,
                episode: block.episode,
                path: context.path,
              } satisfies DiffTarget,
            ],
          }
        : {
            command: SHOW_OUTSIDE,
            arguments: [{ uri: context.uri.toString(), line } satisfies WhyTarget],
          };
    const says = new vscode.CodeLens(range, {
      title: l.t("editor.lens.unattributed"),
      command: "",
      tooltip: block.confidence ? l.coded(block.confidence.reason) : undefined,
    });
    // Source Control of this computer has no diff of a file of desktop.
    if (block.event === null && hostArg(context.host).host !== undefined) return [says];
    return [says, new vscode.CodeLens(range, { title: l.t("editor.lens.diffShort"), ...target })];
  }
  const e = context.episode;
  const commandText = context.via ?? commandOf(block.confidence);
  const mark =
    commandText && block.confidence?.level === "command" ? "" : confidenceMark(l, block.confidence);
  const parts = [
    `● ${actorLabel(l, block.actor, context.tool)}`,
    ...(e
      ? [l.t("editor.lens.number", { number: e.number })]
      : block.episode !== null
        ? [l.t("editor.lens.episodeId", { id: block.episode })]
        : []),
    // Who, which episode and when come first, and the longest words (the step, or the command)
    // last: a lens is one line that the editor's width cuts at its end (N4-P2-38), so what is cut
    // is the end of the step's sentence, never the time or the check.
    ageLabel(l, block.at, context.now),
    ...(mark ? [mark] : []),
  ];
  if (e && e.actor !== "person" && e.actor !== "git") {
    parts.push(verifyLabel(l, e.verification.state));
  }
  // A change found after a command says which command; every other edit says its step. The
  // tooltip says it whole.
  const what = commandText
    ? {
        text: byCommandLabel(l, commandText),
        full: l.t("editor.lens.by", { command: clip(commandText, 200) }),
      }
    : context.step
      ? {
          text: l.t("editor.lens.step", { number: context.step.number, text: context.step.text }),
          full: l.t("editor.lens.step", {
            number: context.step.number,
            text: context.step.full ?? context.step.text,
          }),
        }
      : context.editing
        ? {
            text: l.t("editor.lens.editing", { path: context.editing }),
            full: l.t("editor.lens.editing", { path: context.editing }),
          }
        : undefined;
  if (what) parts.push(what.text);
  const target: DiffTarget = {
    ...hostArg(context.host),
    workspace: context.workspace,
    event: block.event ?? 0,
    episode: block.episode,
    path: context.path,
  };
  const why: WhyTarget = { uri: context.uri.toString(), line };
  return [
    new vscode.CodeLens(range, {
      title: parts.join(" · "),
      ...openWriter(block.session, block.event, context.host),
      tooltip: what ? `${what.full}\n${l.t("editor.lens.open")}` : l.t("editor.lens.open"),
    }),
    new vscode.CodeLens(range, {
      title: l.t("editor.lens.whyShort"),
      command: "lemon.whyChanged",
      arguments: [why],
      tooltip: l.t("editor.lens.why"),
    }),
    new vscode.CodeLens(range, {
      title: l.t("editor.lens.diffShort"),
      command: "lemon.showDiff",
      arguments: context.diffArgs ?? [target],
      tooltip: l.t("editor.lens.diff"),
    }),
    ...(block.event === null
      ? []
      : [
          new vscode.CodeLens(range, {
            title: l.t("editor.lens.revert"),
            command: "lemon.revertEdit",
            arguments: [revertTarget(context.workspace, block.event, context.path, context.host)],
            tooltip: l.t("editor.lens.revertTip"),
          }),
        ]),
  ];
}

export interface WhyInput {
  range: EventRange;
  /** The lines of the card: the range itself. */
  start: number;
  end: number;
  uriPath: string;
  /** The host that holds the file: `local` when left out. */
  host?: string | undefined;
  workspace: string;
  detail: EpisodeDetail | undefined;
  episode: Episode | undefined;
  /** The session of the lines: its title, for lines before its first instruction, and its tool. */
  session?: Session | undefined;
  assumptions: Decision[];
  l: Localizer;
  now?: number;
  /** The command that made these lines, when the host found the change after a command. */
  via?: string | undefined;
  /** The steps of the lines' session: the card names the one the agent was on (section 6.9). */
  steps?: readonly Step[] | undefined;
}

/** The longest a card quotes the person's instruction, a step and the agent. */
const CARD_TEXT_MAX = 200;

/** A line of code as a code span, so that no character of it is read as a mark. */
const asCode = (line: string) => (line.includes("`") ? line : `\`${line}\``);

/**
 * The line a message opens with, by the rule of the host's steps (section 9.3, `lines_said` of
 * host/src/steps/classify.rs). A heading, a rule and a code block say nothing by themselves. A line
 * that ends with a colon takes the first item or line of code after it along, with `…` when there is
 * more; before a table, a heading and the end it stands without its colon.
 */
function openingLine(text: string): string {
  let opening: string | undefined;
  let unsaid: string | undefined;
  let took: "item" | "code" | undefined;
  let fence = "";
  for (const line of text.split("\n").map((raw) => raw.trim())) {
    if (line === "") continue;
    const mark = /^(`{3,}|~{3,})[^`]*$/.exec(line)?.[1];
    if (mark) {
      if (fence === "") fence = mark;
      else if (mark.startsWith(fence)) fence = "";
      continue;
    }
    if (fence !== "") {
      if (opening === undefined) unsaid ??= asCode(line);
      else if (took === "code") return `${opening} …`;
      else if (took === undefined) {
        opening += ` ${asCode(line)}`;
        took = "code";
      }
      continue;
    }
    if (/^#{1,6}\s/.test(line) || /^([-*_=] ?){3,}$/.test(line)) {
      if (opening !== undefined) break;
      unsaid ??= line;
      continue;
    }
    const item = /^(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(\S.*)$/.exec(line)?.[1];
    if (opening === undefined) {
      opening = item ?? line;
      if (!/[:：][*_]*$/.test(opening)) return opening;
    } else if (took !== undefined) return took === "item" && item ? `${opening} …` : opening;
    else if (line.startsWith("|")) break;
    else {
      opening += ` ${item ?? line}`;
      if (item === undefined) return opening;
      took = "item";
    }
  }
  if (opening === undefined) return unsaid ?? "";
  return took === undefined ? opening.replace(/[:：]([*_]*)$/, "$1") : opening;
}

/**
 * The first sentence of an agent's message, without the marks of Markdown. A hover is at most
 * 250 px high, so a whole reply would push the rows under it out of sight.
 */
export function firstSentence(text: string): string {
  const line = openingLine(text);
  // A mark inside code ends no sentence.
  const words = line.replace(/(`+)(?!`).*?[^`]\1(?!`)/g, (code) => "x".repeat(code.length));
  const end = /(?<!\b(?:e\.g|i\.e|vs|cf))[.!?…]["'”’)*_]*(?=\s|$)(?: …$)?|[。！？]/.exec(words);
  return clip(plainLine(end ? line.slice(0, end.index + end[0].length) : line), CARD_TEXT_MAX);
}

function linesLabel(l: Localizer, start: number, end: number): string {
  return start === end
    ? l.t("editor.why.line", { line: start })
    : l.t("editor.why.lines", { start, end });
}

/**
 * The confidence row: `Likely, 82%: 94% of the agent's lines are in this change, …`. When the reason
 * is the command and the row above says it already (`told`), only the name.
 */
function confidenceRow(l: Localizer, confidence: Confidence, told: boolean): string {
  const name = `**${l.t("editor.why.confidence")}** ${escapeMd(confidenceName(l, confidence))}`;
  return told && commandOf(confidence) !== undefined
    ? name
    : `${name}: ${escapeMd(l.coded(confidence.reason))}`;
}

/**
 * The Why card: links, episode, step, confidence, instruction, agent message, assumptions and
 * verification. The links stand in the first row and rows that belong together share a paragraph:
 * VS Code gives a hover 250 px, and what does not fit has to be scrolled to.
 */
export function whyCard(input: WhyInput): vscode.MarkdownString {
  const { range, detail, episode, l } = input;
  const md = new vscode.MarkdownString();
  md.isTrusted = {
    enabledCommands: [
      "lemon.openSessionWindow",
      "lemon.showDiff",
      "lemon.confirmDecision",
      "lemon.revertEdit",
    ],
  };
  const open = openWriter(range.session, range.event, input.host);
  const target: DiffTarget = {
    ...hostArg(input.host),
    workspace: input.workspace,
    event: range.event,
    episode: range.episode,
    path: input.uriPath,
  };
  const heading = [
    `**${l.t("editor.why.title")}** · ${linesLabel(l, input.start, input.end)}`,
    `[${l.t("editor.why.openEpisode")}](${commandLink(open.command, ...open.arguments)})`,
    `[${l.t("editor.lens.diff")}](${commandLink("lemon.showDiff", target)})`,
    `[${l.t("editor.lens.revert")}](${commandLink("lemon.revertEdit", revertTarget(input.workspace, range.event, input.uriPath, input.host))})`,
  ].join(" · ");

  const change: string[] = [];
  const title = episode
    ? `${l.t("editor.lens.number", { number: episode.number })} ${escapeMd(clip(titleWords(l, episode), 80))}`
    : range.episode !== null
      ? String(range.episode)
      : escapeMd(clip(input.session ? titleWords(l, input.session) : "", 80));
  // The person's own episodes carry their writer in the title (`Your edits`): no second label.
  const writer =
    range.actor === "person"
      ? ""
      : ` · ${escapeMd(actorLabel(l, range.actor, input.session?.tool ?? detail?.session.tool))}`;
  const age = ageLabel(l, range.at, input.now ?? Date.now());
  change.push(`**${l.t("editor.why.episode")}** ${title}${writer} · ${age}`);
  const step = saidEditStep(
    input.steps ?? detail?.steps ?? [],
    { episode: range.episode, event: range.event, at: range.at },
    (s) => (s.textCode ? l.coded(s.textCode) : s.text),
  );
  if (step) {
    const words = `${step.number}: ${escapeMd(clip(step.text, CARD_TEXT_MAX))}`;
    const says = l.t(`editor.why.provenance.${step.provenance}`);
    change.push(`**${l.t("editor.why.step")}** ${words} · _${says}_`);
  }
  const command = input.via ?? commandOf(range.confidence);
  if (command) change.push(`**${l.t("editor.why.changedBy")}** \`${codeSpan(command, 120)}\``);
  if (range.confidence) change.push(confidenceRow(l, range.confidence, command !== undefined));
  else if (!range.exact) change.push(`_${l.t("editor.why.matched")}_`);

  const words: string[] = [];
  const events = detail?.events ?? [];
  const prompts = events.filter((e) => e.detail.kind === "prompt");
  const prompt = [...prompts].reverse().find((e) => e.id < range.event) ?? prompts[0];
  if (prompt && prompt.detail.kind === "prompt") {
    const asked = escapeMd(clip(prompt.detail.text, CARD_TEXT_MAX));
    const who = episode?.subagent ? l.t("editor.why.subagentAsked") : l.t("editor.why.youAsked");
    words.push(`**${who}** "${asked}"`);
  }
  const messages = events.filter((e) => e.detail.kind === "message" && !e.detail.subagent);
  const message = messages.find((e) => e.id > range.event) ?? messages[messages.length - 1];
  const said = message?.detail.kind === "message" ? firstSentence(message.detail.text) : "";
  if (said) words.push(`**${l.t("editor.why.agentSaid")}** ${escapeMd(said)}`);

  const trust: string[] = [];
  for (const d of input.assumptions) {
    // The number is of the file's host and workspace: another decision has it elsewhere.
    const confirm = commandLink("lemon.confirmDecision", {
      ...hostArg(input.host),
      workspace: input.workspace,
      id: d.id,
    });
    trust.push(
      `**${l.t("editor.why.assumed")}** ⚠ ${escapeMd(d.key)}: ${escapeMd(clip(d.value, 80))} ${l.t("editor.why.notConfirmed")} · [${l.t("editor.why.confirm")}](${confirm})`,
    );
  }
  if (episode && episode.actor !== "person" && episode.actor !== "git") {
    const v = episode.verification;
    const checks = v.checks
      .slice(0, 3)
      .map((c) => `${c.failed ? "✕" : "✓"} ${escapeMd(clip(c.command, 60))}`)
      .join(" · ");
    trust.push(
      `**${l.t("editor.why.verified")}** ${escapeMd(verifyLabel(l, v.state))}${checks ? " · " + checks : ""}`,
    );
  }
  // Two spaces before a line break: a new row of the same paragraph.
  const paragraphs = [[heading], change, words, trust].filter((rows) => rows.length > 0);
  md.appendMarkdown(paragraphs.map((rows) => rows.join("  \n")).join("\n\n"));
  return md;
}

/** The card of lines no event owns: LEMON saw the change and not who made it. */
export function outsideCard(input: {
  start: number;
  end: number;
  confidence: Confidence | null;
  l: Localizer;
  uri: vscode.Uri;
  line: number;
  /** The host that holds the file: `local` when left out. */
  host?: string | undefined;
}): vscode.MarkdownString {
  const { l } = input;
  const md = new vscode.MarkdownString();
  md.isTrusted = { enabledCommands: [SHOW_OUTSIDE] };
  md.appendMarkdown(
    `**${l.t("editor.confidence.unattributed")}** · ${linesLabel(l, input.start, input.end)}\n\n`,
  );
  if (input.confidence) md.appendMarkdown(`${escapeMd(l.coded(input.confidence.reason))}\n\n`);
  if (hostArg(input.host).host !== undefined) return md;
  const arg: WhyTarget = { uri: input.uri.toString(), line: input.line };
  md.appendMarkdown(`[${l.t("editor.lens.diffShort")}](${commandLink(SHOW_OUTSIDE, arg)})`);
  return md;
}

let current: Localizer | undefined;
const languageChanged = new vscode.EventEmitter<void>();

/** Fires when the chosen language changes: the lenses and the cards are made again. */
export const onDidChangeLanguage: vscode.Event<void> = languageChanged.event;

/** The localizer ./editor.ts speaks with: the extension's, once `registerCodeLens` ran. */
export function localizer(): Localizer {
  return current ?? { t: (key) => key, coded: (coded) => coded.text };
}

/**
 * Keeps the extension's localizer for the editor surfaces, and registers the command of the Diff
 * lens of Unattributed lines: Source Control shows what changed outside LEMON's view.
 */
export function registerCodeLens(lemon: Lemon): vscode.Disposable[] {
  current = lemon.l10n;
  const change = lemon.l10n.onDidChange(() => languageChanged.fire());
  return [
    new vscode.Disposable(() => change.dispose()),
    new vscode.Disposable(() => {
      if (current === lemon.l10n) current = undefined;
    }),
    vscode.commands.registerCommand(SHOW_OUTSIDE, async (arg?: unknown) => {
      const target = arg as Partial<WhyTarget> | undefined;
      const uri =
        typeof target?.uri === "string"
          ? vscode.Uri.parse(target.uri)
          : vscode.window.activeTextEditor?.document.uri;
      if (!uri) return;
      try {
        await vscode.commands.executeCommand("git.openChange", uri);
      } catch {
        void notify.info(lemon.l10n.t("editor.outside.noDiff"));
      }
    }),
  ];
}
