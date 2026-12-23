// What the approval card, the question card and the rules list send and show (docs/extension.md
// sections 8.4, 8.5, 10.3 and 23.3). Pure: no DOM, no React.
import type { FromWebview } from "../../src/shared/messages";
import type {
  Approval,
  ApprovalDecision,
  ApprovalRule,
  Question,
  RiskSignal,
  RuleMatch,
  RuleRequest,
} from "../../src/shared/session";
import { EDIT_TOOLS, saidMatch } from "../../src/shared/rules";
import { t } from "../l10n";

/** The messages of section 23.3 these components send. */
export type ApprovalMessage = Extract<
  FromWebview,
  { type: "approve" | "saveRule" | "removeRule" | "answer" }
>;

/** Reasons are at most 500 characters (section 8.7). */
export const REASON_LIMIT = 500;

/** The words of section 8.4 whose rules keep two words (`npm install`, `git push`). */
const TWO_WORDS = new Set([
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "cargo",
  "go",
  "git",
  "python",
  "python3",
  "pip",
  "uv",
  "node",
  "make",
  "docker",
]);
const COMMAND_TOOLS = new Set(["Bash", "command", "execCommand"]);

/** The tool's name for people. */
export function toolLabel(tool: string): string {
  if (tool === "claude-code") return t("approval.tool.claudeCode");
  if (tool === "codex") return t("approval.tool.codex");
  return tool;
}

/** `Claude Code`, or `Claude Code on desktop` for a request of a paired desktop. */
export function who(tool: string, host: string): string {
  const label = toolLabel(tool);
  return host === "local" ? label : t("approval.onDesktop", { tool: label });
}

/** A request of the session that waits for the person, with when it was asked. */
export type WaitingRequest = { id: string; at: number } & (
  { approval: Approval; question?: undefined } | { question: Question; approval?: undefined }
);

/**
 * The approvals and questions of a session that wait, oldest first: the order of the `APPROVALS`
 * view, so that no question stays hidden behind an approval. `since` stands for the time of a
 * question whose host does not say when it was asked.
 */
export function waitingRequests(
  approvals: readonly Approval[],
  questions: readonly Question[],
  since = 0,
): WaitingRequest[] {
  return [
    ...approvals
      .filter((approval) => approval.state === "pending")
      .map((approval) => ({ id: approval.id, at: approval.requested, approval })),
    ...questions
      .filter((question) => question.state === "pending")
      .map((question) => ({ id: question.id, at: question.asked || since, question })),
  ].sort((a, b) => a.at - b.at);
}

/** `0:42`, `12:05`, `1:02:09`: how long a request has waited. */
export function waited(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** The folder all files share, with a trailing `/`, or "" when they share none. */
export function commonFolder(paths: string[]): string {
  const folders = paths.map((p) => p.replace(/\\/g, "/").split("/").slice(0, -1));
  if (folders.length === 0) return "";
  const first = folders[0] ?? [];
  let n = first.length;
  for (const folder of folders) {
    let i = 0;
    while (i < n && folder[i] === first[i]) i += 1;
    n = i;
  }
  return n === 0 ? "" : first.slice(0, n).join("/") + "/";
}

/**
 * The words of the rule `Always allow` makes of a command: the host's own answer, so that the
 * button never names a rule that would not answer this command again. A host that does not say
 * (an older one, on a paired desktop) is trusted only with a line that holds nothing but words.
 */
function ruleWords({ detail }: Approval): string[] {
  if (detail.words !== undefined) return detail.words ?? [];
  const words = (detail.command ?? "").trim().split(/ +/).filter(Boolean);
  const plain = words.every((word) => /^[\w./:@%+,-]+$/.test(word));
  const first = words[0];
  if (!plain || first === undefined || first === "cd") return [];
  return words.slice(0, TWO_WORDS.has(first) ? 2 : 1);
}

/** Whether a rule can answer this very request the next time: else nothing is always allowed. */
export function ruleHolds(approval: Approval): boolean {
  const { match } = prefill(approval, null);
  return !("commandPrefix" in match) || match.commandPrefix.length > 0;
}

/**
 * The rule `Always allow` saves for this request (section 8.4), as the host prefills it. A command
 * no rule of words covers has none of them: the draft the rule form starts from.
 */
export function prefill(approval: Approval, session: number | null): RuleRequest {
  const risk = [...new Set(approval.risk.map((s) => s.kind))];
  const agent = approval.tool;
  let match: RuleMatch = { any: true };
  if (COMMAND_TOOLS.has(approval.toolName)) {
    match = { commandPrefix: ruleWords(approval) };
  } else if (EDIT_TOOLS.has(approval.toolName)) {
    const folder = commonFolder((approval.detail.files ?? []).map((f) => f.path));
    match = { pathGlob: folder + "**" };
  }
  return { match, agent, session, risk };
}

/** Why nothing always allows this command: it writes a file, or it is more than one command. */
export function whyNoRule(approval: Approval): string | null {
  if (ruleHolds(approval)) return null;
  return t(approval.detail.writes ? "approval.noRule.writes" : "approval.noRule.parts");
}

/**
 * What a rule with this match covers (section 8.4), for the rule form and Always allow. `why`: why
 * no rule covers the request at hand.
 */
export function covers(match: RuleMatch, why: string | null = null): string | null {
  if ("commandPrefix" in match) {
    const scope = t("approval.rule.covers.command");
    return why ? `${scope} ${why}` : scope;
  }
  if ("pathGlob" in match) return t("approval.rule.covers.files");
  return null;
}

/** The label of the `Always allow` button of this request. */
export function alwaysLabel(approval: Approval): string {
  const { match } = prefill(approval, null);
  if ("commandPrefix" in match) {
    return t("approval.always.command", { words: match.commandPrefix.join(" ") });
  }
  if ("pathGlob" in match) {
    const folder = match.pathGlob.replace(/\*\*$/, "");
    return folder ? t("approval.always.edit", { folder }) : t("approval.always.editAny");
  }
  return t("approval.always.tool", { tool: approval.toolName });
}

/** The card's first line: `Claude Code asks to run npm install date-fns@4`. */
export function asks(approval: Approval, translate: (coded: Approval["title"]) => string): string {
  const whom = who(approval.tool, approval.host);
  const files = approval.detail.files ?? [];
  if (
    approval.title.code === "approval.title.note" ||
    approval.title.code === "approval.title.notes"
  ) {
    return t("approval.asks.other", { who: whom, title: translate(approval.title) });
  }
  if (approval.kind === "command" && approval.detail.command) {
    return t("approval.asks.command", { who: whom, command: approval.detail.command });
  }
  if (approval.kind === "edit" && files.length > 0) {
    return t("approval.asks.edit", { who: whom, count: files.length });
  }
  if (approval.kind === "tool") {
    return t("approval.asks.tool", { who: whom, name: approval.toolName });
  }
  return t("approval.asks.other", { who: whom, title: translate(approval.title) });
}

/** Where the card's `⌄` menu opens, and the most height it may take there. */
export interface MenuPlace {
  side: "below" | "above";
  maxHeight: number | null;
}

/**
 * Where the `⌄` menu fits (approval-always-menu): below the buttons when it fits there, else above
 * them when it fits there, else on the side with more room, its height held to that room and its
 * items scrolled, so it is never cut by the window's edge. `bounds` is the visible part of the
 * webview the card is in; 4 px stay free at the edge.
 */
export function menuPlace(
  anchor: { top: number; bottom: number },
  height: number,
  bounds: { top: number; bottom: number },
): MenuPlace {
  const below = bounds.bottom - anchor.bottom - 4;
  const above = anchor.top - bounds.top - 4;
  if (height <= below) return { side: "below", maxHeight: null };
  if (height <= above) return { side: "above", maxHeight: null };
  return below >= above
    ? { side: "below", maxHeight: Math.max(0, below) }
    : { side: "above", maxHeight: Math.max(0, above) };
}

/**
 * Which edge of the `⌄` menu lines up with its button (N3-P2-9): its end edge under the
 * chevron's end edge (the right edge, the left one right to left), so it opens under the chevron
 * and over Always allow; or, where that would pass the window's edge on that side, its start edge
 * under Always allow's start edge. `anchor` is the split button, Always allow and its `⌄`.
 */
export function menuAlign(
  anchor: { left: number; right: number },
  width: number,
  bounds: { left: number; right?: number },
  rtl = false,
): "end" | "start" {
  if (rtl) return anchor.left + width <= (bounds.right ?? Infinity) - 4 ? "end" : "start";
  return anchor.right - width >= bounds.left + 4 ? "end" : "start";
}

/** Where the `⌄` menu opens in the window, as `alwaysMenuPlace` finds it. */
export interface MenuLayer extends MenuPlace {
  align: "end" | "start";
  /** The menu's top and left edges in the window's coordinates (`position: fixed`). */
  top: number;
  left: number;
}

/** 2 px between the menu and its button; 4 px free at the window's edge for a held height. */
const GAP = 2;
const EDGE = 4;

/**
 * Where the `⌄` menu opens as a layer (approval-always-menu): in the top layer, in the window's
 * coordinates, so no box of the card holds it and opening it moves nothing on the card. Under the
 * split button `anchor` (Always allow and its `⌄`) whenever the whole menu fits inside the window
 * there, so the request it answers stays in view (it may lie over the composer); above it only
 * when it does not fit below and fits there; else on the side with more room, its height held to
 * that room, 4 px inside the window, where its items scroll. Its end edge is under the `⌄`'s, or
 * its start edge under Always allow's near the window's edge (menuAlign); it stays 4 px inside
 * the window `view` across.
 */
export function alwaysMenuPlace(
  anchor: { top: number; bottom: number; left: number; right: number },
  menu: { width: number; height: number },
  view: { width: number; height: number },
  rtl = false,
): MenuLayer {
  // The room under and over the buttons, to the window's edges.
  const below = view.height - anchor.bottom - GAP;
  const above = anchor.top - GAP;
  const side: MenuPlace["side"] =
    menu.height <= below || (menu.height > above && below >= above) ? "below" : "above";
  const room = side === "below" ? below : above;
  const maxHeight = menu.height <= room ? null : Math.max(0, room - EDGE);
  const height = maxHeight ?? menu.height;
  const align = menuAlign(anchor, menu.width, { left: 0, right: view.width }, rtl);
  // Left to right the end edge is the right one; right to left, the left one.
  const byLeftEdge = (align === "end") === rtl;
  const edge = byLeftEdge ? anchor.left : anchor.right - menu.width;
  return {
    side,
    maxHeight,
    align,
    top: side === "below" ? anchor.bottom + GAP : anchor.top - GAP - height,
    left: Math.min(Math.max(EDGE, edge), Math.max(EDGE, view.width - menu.width - EDGE)),
  };
}

/** The words of a rule's match. */
export function matchLabel(match: RuleMatch, toolName: string): string {
  const [name, args] = saidMatch(match, toolName);
  return t(`approval.match.${name}`, args);
}

/** The words of a risk kind. */
export function riskKindLabel(kind: RiskSignal["kind"]): string {
  return t(`approval.riskKind.${kind}`);
}

// ------------------------------------------------------------------------------- messages

function trimmed(text: string | undefined): string | undefined {
  const value = (text ?? "").trim().slice(0, REASON_LIMIT);
  return value === "" ? undefined : value;
}

/** Approve (`alt+a`): the decision `allow`. */
export function approveMessage(approval: Approval): ApprovalMessage {
  return { type: "approve", host: approval.host, approval: approval.id, decision: "allow" };
}

/** Deny (`alt+d`): the text typed in the composer goes with it as the reason (section 8.5). */
export function denyMessage(
  approval: Approval,
  reason?: string,
  decision: Extract<ApprovalDecision, "deny" | "denyStop"> = "deny",
): ApprovalMessage {
  const text = trimmed(reason);
  return {
    type: "approve",
    host: approval.host,
    approval: approval.id,
    decision,
    ...(text === undefined ? {} : { reason: text }),
  };
}

/** Always allow, or Only for this session: the decision with the rule it saves. */
export function ruleMessage(approval: Approval, rule: RuleRequest): ApprovalMessage {
  return {
    type: "approve",
    host: approval.host,
    approval: approval.id,
    decision: rule.session === null ? "allowAlways" : "allowSession",
    rule,
  };
}

/** An answer to a question: an option, a text, or Dismiss. */
export function answerMessage(
  question: Question,
  host: string,
  answer: { option: number } | { text: string } | { dismiss: true },
): ApprovalMessage {
  if ("option" in answer) {
    return { type: "answer", host, question: question.id, option: answer.option };
  }
  if ("dismiss" in answer) return { type: "answer", host, question: question.id, dismiss: true };
  return { type: "answer", host, question: question.id, answer: answer.text.slice(0, 20_000) };
}

/** A rule edited in the list. */
export function saveRuleMessage(host: string, rule: ApprovalRule): ApprovalMessage {
  return { type: "saveRule", host, rule };
}

export function removeRuleMessage(host: string, rule: ApprovalRule): ApprovalMessage {
  return { type: "removeRule", host, rule: rule.id };
}

/** Parses the text of a rule's match field back into a match of the same kind. */
export function parseMatch(kind: RuleMatch, text: string): RuleMatch | null {
  const value = text.trim();
  if ("commandPrefix" in kind) {
    const words = value.split(/\s+/).filter(Boolean);
    return words.length >= 1 && words.length <= 8 ? { commandPrefix: words } : null;
  }
  if ("pathGlob" in kind) {
    const glob = value.replace(/\\/g, "/");
    if (glob === "" || glob.startsWith("/") || /^[A-Za-z]:/.test(glob) || glob.includes("..")) {
      return null;
    }
    return { pathGlob: glob };
  }
  return kind;
}

/** The editable text of a match. */
export function matchText(match: RuleMatch): string {
  if ("commandPrefix" in match) return match.commandPrefix.join(" ");
  if ("pathGlob" in match) return match.pathGlob;
  return "";
}

/**
 * The folder of a session's own tree: the workspace's root, or the worktree the journal names
 * relative to it (`../worktrees/cr-1/a` of an isolated Run).
 */
export function treeFolder(root: string | undefined, tree: string): string | undefined {
  if (!root || !tree) return root;
  if (/^([A-Za-z]:)?[\\/]/.test(tree)) return tree;
  const parts = root.replace(/(?<=.)[\\/]+$/, "").split(/[\\/]/);
  for (const part of tree.split(/[\\/]/)) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return parts.join(root.includes("\\") ? "\\" : "/");
}

/**
 * The working directory of a request as the card writes it (N5-P2-5): relative to the session's
 * tree, nothing at the root itself (the card already says the workspace), and whole when it is
 * outside the root or the root is not known.
 */
export function relativeCwd(cwd: string | undefined, root: string | undefined): string | null {
  if (!cwd) return null;
  if (!root) return cwd;
  // Windows writes one folder in several ways: `c:\\work` of the editor, `C:\\Work` of a process.
  const clean = (path: string) => {
    const plain = path.replace(/\\/g, "/").replace(/(?<=.)\/+$/, "");
    return /^[A-Za-z]:/.test(plain) ? plain.toLowerCase() : plain;
  };
  const here = clean(cwd);
  const base = clean(root);
  if (here === base) return null;
  // The part under the root in the request's own separators (`src\\api` on Windows).
  return here.startsWith(`${base}/`) ? cwd.slice(base.length + 1).replace(/[\\/]+$/, "") : cwd;
}
