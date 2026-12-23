// Tool approvals and questions in VS Code (docs/extension.md sections 6.7, 8.4 to 8.6 and 10.3):
// the `APPROVALS` view with its `Rules` node, the approval
// notification and the queue notification after no window was open, the commands `lemon.approve`,
// `lemon.deny`, `lemon.editRule` and `lemon.removeRule`, the webview messages `approve`, `saveRule`,
// `removeRule` and `answer` (section 23.3), and `approval.configure` with `lemon.risk.alwaysAsk`.
import * as vscode from "vscode";
import type { Lemon } from "./extension";
import { agentNumber, clip, sessionTitle as sessionTitleOf } from "./format";
import { newChangeId } from "./journal";
import { bindLocalizedTitle, type L10n } from "./l10n";
import { notify } from "./notify";
import { activeRemote, isAway, onDidChangeRemote } from "./remote";
import type { Session } from "./shared/journal";
import { saidOf } from "./shared/does";
import { MESSAGE_LIMITS } from "./shared/messages";
import { saidMatch } from "./shared/rules";
import type {
  Approval,
  ApprovalDecision,
  ApprovalRule,
  Question,
  RiskSignal,
  RuleMatch,
  RuleRequest,
} from "./shared/session";
import { KIND_ICON } from "./risk";
import { agentIcon, type TreeServed } from "./tree";
import { plainLine } from "./window/plainLine";

export const APPROVALS_VIEW = "lemon.approvals";
export const APPROVAL_COMMANDS = [
  "lemon.approve",
  "lemon.deny",
  "lemon.editRule",
  "lemon.removeRule",
] as const;
/** The setting of section 8.4 that `approval.configure` sends to each local host. */
export const ALWAYS_ASK = "lemon.risk.alwaysAsk";
export const LOCAL = "local";

const DECISIONS: readonly ApprovalDecision[] = [
  "allow",
  "allowSession",
  "allowAlways",
  "deny",
  "denyStop",
];
const AGENTS = new Set(["claude-code", "codex", "*"]);
const KINDS = new Set([
  "outside-write",
  "mass-delete",
  "network",
  "secret",
  "force",
  "dependencies",
]);
const APPROVAL_ID = /^a-[0-9a-f]{16}$/;
const RULE_ID = /^r-[0-9a-f]{16}$/;
const QUESTION_ID = /^q-[0-9]{1,18}$/;
const WORKSPACE_ID = /^[A-Za-z0-9_-]{1,64}$/;

// ------------------------------------------------------------------------------- the model

/** Where a request came from, besides its host's name. */
interface Origin {
  host: string;
  /** What its host's clock is ahead of this computer's (desktop's, section 15.3). */
  ahead?: number;
  /** Its host does not answer now: the request is as it was read last. */
  away?: true;
}

/** A request waiting for the person: an approval or a question, with where it came from. */
export type Pending = Origin &
  (
    | { kind: "approval"; approval: Approval; title: string }
    | { kind: "question"; question: Question; tool: string; asked: number }
  );

/** The time a request has waited from, by this computer's clock. */
export function since(item: Pending): number {
  return (item.kind === "approval" ? item.approval.requested : item.asked) - (item.ahead ?? 0);
}

/** One request among those of every host. */
export function keyOf(item: Pending): string {
  return `${item.host}\n${idOf(item)}`;
}

export function idOf(item: Pending): string {
  return item.kind === "approval" ? item.approval.id : item.question.id;
}

/** What the notifications and the rows need of a request's session. */
interface SessionInfo extends Pick<Session, "title" | "number"> {
  tool: string;
}

export function sessionOf(item: Pending): number {
  return item.kind === "approval" ? item.approval.session : item.question.session;
}

function sessionKey(item: Pending): string {
  return `${item.host}\n${sessionOf(item)}`;
}

/** Oldest first: the order of the quick pick and of the status bar's click (section 8.5). */
export function oldestFirst(items: readonly Pending[]): Pending[] {
  return [...items].sort((a, b) => since(a) - since(b) || idOf(a).localeCompare(idOf(b)));
}

/** `0:42`, `12:05`, `1:02:09`. */
export function waited(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

export function toolLabel(l10n: L10n, tool: string): string {
  if (tool === "claude-code") return l10n.t("approvals.tool.claudeCode");
  if (tool === "codex") return l10n.t("approvals.tool.codex");
  if (tool === "cursor") return l10n.t("approvals.tool.cursor");
  return tool;
}

function who(l10n: L10n, tool: string, host: string): string {
  const label = toolLabel(l10n, tool);
  return host === LOCAL ? label : l10n.t("approvals.item.desktop", { tool: label });
}

function kinds(l10n: L10n, risk: readonly RiskSignal[]): string {
  return [...new Set(risk.map((s) => s.kind))]
    .map((kind) => l10n.t(`approvals.kind.${kind}`))
    .join(", ");
}

/** What the command of a request does here, in the words of its card (section 8.5). */
function does(l10n: L10n, approval: Approval): string {
  return saidOf(approval)
    .does.map((said) => l10n.coded(said))
    .join(" · ");
}

/**
 * What an agent wrote in Markdown, as plain words: VS Code shows the marks in a row, a pick and a
 * notification (section 6.4). A command and a path are no Markdown and never go through here.
 */
const plain = (text: string) => plainLine(text) || text;

/** The tree row's label: the command, or the request's title. */
export function itemLabel(item: Pending): string {
  if (item.kind === "question") return plain(item.question.question);
  const { approval } = item;
  return approval.kind === "command" && approval.detail.command && !isNoteTitle(approval)
    ? approval.detail.command
    : titleOf(item);
}

/** The title of an approval; the values of LEMON's notes are the agent's words. */
function titleOf(item: Extract<Pending, { kind: "approval" }>): string {
  return isNoteTitle(item.approval) ? plain(item.title) : item.title;
}

function isNoteTitle(approval: Approval): boolean {
  return (
    approval.title.code === "approval.title.note" || approval.title.code === "approval.title.notes"
  );
}

/** The tree row's description: `Claude Code · network · waiting 0:42` (section 6.7). */
export function itemDescription(l10n: L10n, item: Pending, now: number): string {
  const line = itemWaits(l10n, item, now);
  return item.away ? `${line} · ${l10n.t("approvals.item.away")}` : line;
}

function itemWaits(l10n: L10n, item: Pending, now: number): string {
  const time = waited(now - since(item));
  if (item.kind === "question") {
    return l10n.t("approvals.item.question", { tool: who(l10n, item.tool, item.host), time });
  }
  const tool = who(l10n, item.approval.tool, item.host);
  const risk = kinds(l10n, item.approval.risk);
  return risk
    ? l10n.t("approvals.item.risk", { tool, risk, time })
    : l10n.t("approvals.item.plain", { tool, time });
}

/**
 * The row in words, for its tooltip and its accessible name: what is asked, then how long it waits,
 * `npm install date-fns@4, waiting for 42 seconds`.
 */
export function itemSentence(l10n: L10n, item: Pending, now: number): string {
  const seconds = Math.max(0, Math.floor((now - since(item)) / 1000));
  const [unit, count] =
    seconds < 60
      ? (["seconds", seconds] as const)
      : seconds < 3600
        ? (["minutes", Math.floor(seconds / 60)] as const)
        : (["hours", Math.floor(seconds / 3600)] as const);
  return l10n.t(`approvals.item.${unit}`, { ask: itemLabel(item), count });
}

/** Who asks, with what risk, and whether its computer is away: the rest of the row in words. */
function itemContext(l10n: L10n, item: Pending): string[] {
  const agent = item.kind === "approval" ? item.approval.tool : item.tool;
  const about =
    item.kind === "question"
      ? l10n.t("approvals.item.questionShort")
      : kinds(l10n, item.approval.risk);
  return [
    who(l10n, agent, item.host),
    ...(about ? [about] : []),
    ...(item.kind === "approval" ? [does(l10n, item.approval)].filter(Boolean) : []),
    ...(item.away ? [l10n.t("approvals.item.away")] : []),
  ];
}

/**
 * The notification of a new request (section 6.7): its message and its detail. A session without a
 * title is named by its agent and `sessionNumber`, the number of its newest episode.
 */
export function notification(
  l10n: L10n,
  item: Pending,
  sessionTitle: string | undefined,
  sessionNumber?: number | null,
): { message: string; detail: string } {
  const agent = item.kind === "approval" ? item.approval.tool : item.tool;
  const session =
    sessionTitle && sessionTitle.trim() !== ""
      ? plain(sessionTitleOf(l10n, sessionTitle))
      : agentNumber(l10n, toolLabel(l10n, agent), sessionNumber);
  if (item.kind === "question") {
    return {
      message: l10n.t("approvals.notify.question", {
        who: who(l10n, item.tool, item.host),
        question: plain(item.question.question),
      }),
      detail: l10n.t("approvals.notify.detailPlain", { session }),
    };
  }
  const { approval } = item;
  const whom = who(l10n, approval.tool, item.host);
  const files = approval.detail.files ?? [];
  const message =
    approval.kind === "command" && approval.detail.command && !isNoteTitle(approval)
      ? l10n.t("approvals.notify.command", { who: whom, command: approval.detail.command })
      : approval.kind === "edit" && files.length > 0
        ? l10n.t("approvals.notify.edit", { who: whom, count: files.length })
        : l10n.t("approvals.notify.other", { who: whom, title: titleOf(item) });
  const risk = kinds(l10n, approval.risk);
  const detail = risk
    ? l10n.t("approvals.notify.detail", { risk, session })
    : l10n.t("approvals.notify.detailPlain", { session });
  const done = does(l10n, approval);
  return { message, detail: done ? `${done} · ${detail}` : detail };
}

/** The words of a rule's match. */
export function matchLabel(l10n: L10n, rule: Pick<ApprovalRule, "match" | "toolName">): string {
  const [name, args] = saidMatch(rule.match, rule.toolName);
  return l10n.t(`approvals.match.${name}`, args);
}

/** The rule row's description: its agents, its sessions and its risk kinds. */
export function ruleDescription(l10n: L10n, rule: ApprovalRule): string {
  const agents = rule.agent === "*" ? l10n.t("approvals.rule.all") : toolLabel(l10n, rule.agent);
  const sessions =
    rule.session === null
      ? l10n.t("approvals.rule.every")
      : l10n.t("approvals.rule.session", { session: rule.session });
  const parts = [agents, sessions];
  if (rule.risk.length > 0) {
    parts.push(
      l10n.t("approvals.rule.risk", {
        kinds: rule.risk.map((k) => l10n.t(`approvals.kind.${k}`)).join(", "),
      }),
    );
  }
  return parts.join(" · ");
}

/** Validates a reason typed for Deny: at most 500 characters (section 8.7). */
export function reasonError(l10n: L10n, text: string): string | undefined {
  return text.length > MESSAGE_LIMITS.reason ? l10n.t("approvals.deny.tooLong") : undefined;
}

/** Parses the text of a match field back into a match of the same kind, or null. */
export function parseMatch(kind: RuleMatch, text: string): RuleMatch | null {
  const value = text.trim();
  if ("commandPrefix" in kind) {
    const words = value.split(/\s+/).filter(Boolean);
    return words.length >= 1 && words.length <= 8 && words.every((w) => w.length <= 200)
      ? { commandPrefix: words }
      : null;
  }
  if ("pathGlob" in kind) {
    const glob = value.replace(/\\/g, "/");
    if (
      glob === "" ||
      glob.length > MESSAGE_LIMITS.path ||
      glob.startsWith("/") ||
      /^[A-Za-z]:/.test(glob) ||
      glob.split("/").includes("..")
    ) {
      return null;
    }
    return { pathGlob: glob };
  }
  return kind;
}

// ------------------------------------------------------------------- the webview messages

/** The messages of section 23.3 this module answers. */
export type ApprovalMessage =
  | {
      type: "approve";
      host: string;
      approval: string;
      decision: ApprovalDecision;
      reason?: string;
      rule?: RuleRequest;
    }
  | { type: "saveRule"; host: string; rule: ApprovalRule }
  | { type: "removeRule"; host: string; rule: string }
  | {
      type: "answer";
      host: string;
      question: string;
      answer?: string;
      option?: number;
      dismiss?: boolean;
    };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const isCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const hasOnly = (o: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(o).every((k) => keys.includes(k));

function parseRuleMatch(raw: unknown): RuleMatch | null {
  if (!isObject(raw) || Object.keys(raw).length !== 1) return null;
  if (Array.isArray(raw.commandPrefix)) {
    const words = raw.commandPrefix;
    return words.length >= 1 && words.length <= 8 && words.every((w) => isText(w, 200) && w !== "")
      ? { commandPrefix: words as string[] }
      : null;
  }
  if (isText(raw.pathGlob, MESSAGE_LIMITS.path)) {
    return parseMatch({ pathGlob: "" }, raw.pathGlob);
  }
  if (raw.readOnly === true) return { readOnly: true };
  if (raw.lemonNotes === true) return { lemonNotes: true };
  if (raw.any === true) return { any: true };
  return null;
}

function parseRisk(raw: unknown): RiskSignal["kind"][] | null {
  if (!Array.isArray(raw) || raw.length > KINDS.size) return null;
  return raw.every((k) => typeof k === "string" && KINDS.has(k))
    ? (raw as RiskSignal["kind"][])
    : null;
}

function parseRuleRequest(raw: unknown): RuleRequest | null {
  if (!isObject(raw) || !hasOnly(raw, ["match", "agent", "session", "risk"])) return null;
  const match = parseRuleMatch(raw.match);
  const risk = parseRisk(raw.risk);
  if (!match || !risk || typeof raw.agent !== "string" || !AGENTS.has(raw.agent)) return null;
  if (raw.session !== null && !isCount(raw.session)) return null;
  return {
    match,
    agent: raw.agent as RuleRequest["agent"],
    session: raw.session as number | null,
    risk,
  };
}

function parseRule(raw: unknown): ApprovalRule | null {
  if (!isObject(raw)) return null;
  const base = parseRuleRequest({
    match: raw.match,
    agent: raw.agent,
    session: raw.session,
    risk: raw.risk,
  });
  if (!base) return null;
  if (typeof raw.id !== "string" || !RULE_ID.test(raw.id)) return null;
  if (typeof raw.workspace !== "string" || !WORKSPACE_ID.test(raw.workspace)) return null;
  if (!isText(raw.toolName, 200) || raw.toolName.trim() === "") return null;
  if (!isCount(raw.created) || !isCount(raw.seq)) return null;
  return {
    id: raw.id,
    workspace: raw.workspace,
    agent: base.agent,
    toolName: raw.toolName,
    match: base.match,
    session: base.session,
    risk: base.risk,
    created: raw.created,
    seq: raw.seq,
  };
}

/**
 * Validates an `approve`, `saveRule`, `removeRule` or `answer` message of a webview (types and
 * lengths of section 23.3). Returns null for anything else.
 */
export function parseApprovalMessage(raw: unknown): ApprovalMessage | null {
  if (!isObject(raw) || !isText(raw.host, 200) || raw.host === "") return null;
  const host = raw.host;
  switch (raw.type) {
    case "approve": {
      if (!hasOnly(raw, ["type", "host", "approval", "decision", "reason", "rule"])) return null;
      if (typeof raw.approval !== "string" || !APPROVAL_ID.test(raw.approval)) return null;
      const decision = DECISIONS.find((d) => d === raw.decision);
      if (!decision) return null;
      const out: Extract<ApprovalMessage, { type: "approve" }> = {
        type: "approve",
        host,
        approval: raw.approval,
        decision,
      };
      if (raw.reason !== undefined) {
        if (!isText(raw.reason, MESSAGE_LIMITS.reason) || !decision.startsWith("deny")) return null;
        if (raw.reason.trim() !== "") out.reason = raw.reason;
      }
      if (raw.rule !== undefined) {
        if (decision !== "allowAlways" && decision !== "allowSession") return null;
        const rule = parseRuleRequest(raw.rule);
        if (!rule) return null;
        out.rule = rule;
      }
      return out;
    }
    case "saveRule": {
      if (!hasOnly(raw, ["type", "host", "rule"])) return null;
      const rule = parseRule(raw.rule);
      return rule ? { type: "saveRule", host, rule } : null;
    }
    case "removeRule": {
      if (!hasOnly(raw, ["type", "host", "rule"])) return null;
      return typeof raw.rule === "string" && RULE_ID.test(raw.rule)
        ? { type: "removeRule", host, rule: raw.rule }
        : null;
    }
    case "answer": {
      if (!hasOnly(raw, ["type", "host", "question", "answer", "option", "dismiss"])) return null;
      if (typeof raw.question !== "string" || !QUESTION_ID.test(raw.question)) return null;
      const given = [raw.answer !== undefined, raw.option !== undefined, raw.dismiss === true];
      if (given.filter(Boolean).length !== 1) return null;
      if (raw.dismiss !== undefined && raw.dismiss !== true) return null;
      if (
        raw.answer !== undefined &&
        (!isText(raw.answer, MESSAGE_LIMITS.message) || raw.answer.trim() === "")
      ) {
        return null;
      }
      if (raw.option !== undefined && !isCount(raw.option)) return null;
      const out: Extract<ApprovalMessage, { type: "answer" }> = {
        type: "answer",
        host,
        question: raw.question,
      };
      if (typeof raw.answer === "string") out.answer = raw.answer;
      if (typeof raw.option === "number") out.option = raw.option;
      if (raw.dismiss === true) out.dismiss = true;
      return out;
    }
    default:
      return null;
  }
}

/** The host method and params of a message, without its change ID. */
export function methodOf(message: ApprovalMessage): {
  method: string;
  params: Record<string, unknown>;
} {
  switch (message.type) {
    case "approve": {
      const params: Record<string, unknown> = {
        approval: message.approval,
        decision: message.decision,
      };
      if (message.reason !== undefined) params.reason = message.reason;
      if (message.rule !== undefined) params.rule = message.rule;
      return { method: "approval.decide", params };
    }
    case "saveRule": {
      const { id, workspace, agent, toolName, match, session, risk } = message.rule;
      return {
        method: "approval.saveRule",
        params: { rule: { id, workspace, agent, toolName, match, session, risk } },
      };
    }
    case "removeRule":
      return { method: "approval.removeRule", params: { rule: message.rule } };
    case "answer": {
      const params: Record<string, unknown> = { question: message.question };
      if (message.answer !== undefined) params.answer = message.answer;
      if (message.option !== undefined) params.option = message.option;
      if (message.dismiss) params.dismiss = true;
      return { method: "question.answer", params };
    }
  }
}

/**
 * One change ID per person's action, reused when the same action is repeated (section 23.3), so a
 * second press of Approve sends the same ID and the host applies it once.
 */
export class ChangeIds {
  private readonly ids = new Map<string, string>();
  constructor(private readonly make: () => string = newChangeId) {}

  of(method: string, params: Record<string, unknown>): string {
    const key = method + "\n" + JSON.stringify(params);
    let id = this.ids.get(key);
    if (id === undefined) {
      id = this.make();
      this.ids.set(key, id);
      if (this.ids.size > 500) {
        const first = this.ids.keys().next().value;
        if (first !== undefined) this.ids.delete(first);
      }
    }
    return id;
  }
}

// ------------------------------------------------------------------- the controller

/** What this module needs of a host connection. */
/** How long a request waits for the name of its new session before it is announced without. */
const NEWCOMER_MS = 2_000;

export interface ApprovalHost {
  call(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}

/**
 * What a page does with Alt+A and Alt+D (section 8.5): the session window with a card, or a Run tab,
 * in front hands the key to its page and resolves with true, any other with false.
 */
export type CardKey = (key: "approve" | "deny") => Promise<boolean>;

const cardKeys = new Set<CardKey>();

/** `take` is asked first at each press of the two keys, until the returned value is disposed. */
export function onCardKey(take: CardKey): { dispose(): void } {
  cardKeys.add(take);
  return { dispose: () => void cardKeys.delete(take) };
}

/** Whether a keybinding ran the command: its argument says so (package.json), the palette has none. */
export const fromKey = (arg: unknown): boolean => isObject(arg) && arg.key === true;

/** Whether the page in front took the key of a keybinding. */
async function pageTook(arg: unknown, key: "approve" | "deny"): Promise<boolean> {
  if (!fromKey(arg)) return false;
  for (const take of cardKeys) if (await take(key)) return true;
  return false;
}

interface Loaded {
  pending: Pending[];
  rules: ApprovalRule[];
}

/** What this module needs of a paired desktop (`RemoteHost`, section 15.3). */
export interface RemoteRequests {
  readonly id: string;
  readonly link: { readonly state: string; readonly clockOffsetMs: number | null };
  readonly watch: {
    readonly lastOf: Record<string, number>;
    readonly sessions: Map<string, Map<number, Session>>;
  };
  client(): ApprovalHost;
  kick(): void;
}

/** The hosts whose requests are read: this computer's and the paired desktop's. */
type Side = "local" | "desktop";

const hostError = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** Whether a call the link dropped had left this computer (`RemoteLink`). */
const sentOf = (error: unknown) =>
  isObject(error) && isObject(error.data) && error.data.uncertain !== undefined;

export class Approvals implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private loaded: Loaded = { pending: [], rules: [] };
  /** The requests of the last look, by their key, with their session. */
  private waiting = new Map<string, string>();
  /** The requests the person was told of: in a queue notification, in the window or by one of their own. */
  private readonly told = new Set<string>();
  /** The requests that had a notification of their own: none has a second one. */
  private readonly announced = new Set<string>();
  /** The session whose notification shows, by session key, and the request it shows. */
  private readonly notifying = new Map<string, string>();
  private readonly changes = new ChangeIds();
  private refreshing: Promise<void> | null = null;
  private readonly due = new Set<Side>();
  private configuredFor: unknown = null;
  /** The connection whose queue was announced, by host. */
  private readonly queueShownFor = new Map<string, unknown>();
  /** What of desktop was read last: its link and how far its events go. */
  private remoteRead = "";
  private disposed = false;

  constructor(
    private readonly lemon: Lemon,
    private readonly remote: () => RemoteRequests | null = activeRemote,
  ) {}

  get pending(): readonly Pending[] {
    return this.loaded.pending;
  }

  get rules(): readonly ApprovalRule[] {
    return this.loaded.rules;
  }

  /** The local host connection, when there is one. */
  private host(): ApprovalHost | null {
    return this.lemon.service.client;
  }

  private now(): number {
    return Date.now();
  }

  /**
   * Reads the pending requests and the rules again, of the hosts named; one read at a time, the
   * last one wins.
   */
  refresh(sides: readonly Side[] = ["local", "desktop"]): Promise<void> {
    for (const side of sides) this.due.add(side);
    this.refreshing ??= (async () => {
      while (this.due.size > 0 && !this.disposed) {
        const due = new Set(this.due);
        this.due.clear();
        await this.load(due);
      }
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  /** Desktop's link, sessions or events changed: its requests are read again when they can differ. */
  remoteChanged(): void {
    const remote = this.remote();
    const now = remote ? `${remote.link.state} ${JSON.stringify(remote.watch.lastOf)}` : "";
    if (now === this.remoteRead) return;
    this.remoteRead = now;
    void this.refresh(["desktop"]);
  }

  /**
   * Writes the titles of the loaded requests again in the chosen language and tells the listeners,
   * so the tree and the status bar follow a language change at once, without waiting for the host
   * to answer the reload that follows (section 6.13).
   */
  relocalize(): void {
    const l10n = this.lemon.l10n;
    this.loaded = {
      ...this.loaded,
      pending: this.loaded.pending.map((item) =>
        item.kind === "approval" ? { ...item, title: l10n.coded(item.approval.title) } : item,
      ),
    };
    this.emitter.fire();
  }

  sessionInfo(session: number, host = LOCAL): SessionInfo | undefined {
    const lists: Iterable<Map<number, Pick<Session, "actor" | "title" | "number">>> =
      host === LOCAL
        ? this.lemon.service.stateList().map((state) => state.sessions)
        : (this.remote()?.watch.sessions.values() ?? []);
    for (const sessions of lists) {
      const found = sessions.get(session);
      if (found) return { tool: found.actor, title: found.title, number: found.number };
    }
    return this.newcomers.get(`${host}\n${session}`);
  }

  /** What a host said of the sessions whose request came before the journal read that names them. */
  private readonly newcomers = new Map<string, SessionInfo>();

  /**
   * Asks `host` for the sessions of these requests that the journal read has not brought yet: the
   * first request of a new session is announced at once, by its title and its agent.
   */
  private async meet(
    host: ApprovalHost,
    origin: Origin,
    requests: readonly { session: number }[],
  ): Promise<void> {
    const sessions = new Set(requests.map((request) => request.session));
    await Promise.all(
      [...sessions]
        .filter((session) => !this.sessionInfo(session, origin.host))
        .map(async (session) => {
          try {
            const shown = (await host.call("session.show", { session }, NEWCOMER_MS)) as {
              session?: Pick<Session, "actor" | "title" | "number">;
            };
            if (shown.session)
              this.newcomers.set(`${origin.host}\n${session}`, {
                tool: shown.session.actor,
                title: shown.session.title,
                number: shown.session.number,
              });
          } catch (error) {
            // Its request is announced all the same, by its agent alone.
            this.lemon.log.line(`Session ${session}: ${hostError(error)}`);
          }
        }),
    );
  }

  private async load(sides: ReadonlySet<Side>): Promise<void> {
    const held = (side: Side) =>
      this.loaded.pending.filter((item) => (item.host === LOCAL) === (side === "local"));
    // Desktop first asks its link: this computer's requests do not wait for it.
    const [local, desktop] = await Promise.all([
      sides.has("local") ? this.readLocal() : null,
      sides.has("desktop") ? this.readDesktop(held("desktop")) : null,
    ]);
    if (!local && !desktop) return;
    this.loaded = {
      pending: oldestFirst([...(local?.pending ?? held("local")), ...(desktop ?? held("desktop"))]),
      rules: local?.rules ?? this.loaded.rules,
    };
    this.announce();
    this.emitter.fire();
  }

  /** The requests that wait at `host`. */
  private async requests(host: ApprovalHost, origin: Origin): Promise<Pending[]> {
    const [a, q] = await Promise.all([
      host.call("approval.list", { state: "pending" }),
      host.call("question.list", { state: "pending" }),
    ]);
    const waits = (request: { state: string }) => request.state === "pending";
    const approvals = ((a as { approvals?: Approval[] }).approvals ?? []).filter(waits);
    const questions = ((q as { questions?: Question[] }).questions ?? []).filter(waits);
    await this.meet(host, origin, [...approvals, ...questions]);
    return [
      ...approvals.map((approval): Pending => ({
        ...origin,
        kind: "approval",
        approval,
        title: this.lemon.l10n.coded(approval.title),
      })),
      ...questions.map((question): Pending => ({
        ...origin,
        kind: "question",
        question,
        tool: this.sessionInfo(question.session, origin.host)?.tool ?? "claude-code",
        asked: this.askedAt(origin, question),
      })),
    ];
  }

  /** Desktop's requests; while it does not answer, those read last, marked. */
  private async readDesktop(held: readonly Pending[]): Promise<Pending[] | null> {
    const remote = this.remote();
    if (!remote) return [];
    const away = () => held.map((item): Pending => ({ ...item, away: true }));
    if (remote.link.state !== "connected") return away();
    try {
      return await this.requests(remote.client(), {
        host: remote.id,
        ahead: remote.link.clockOffsetMs ?? 0,
      });
    } catch (error) {
      if (isAway(error)) return away();
      this.lemon.log.line(`Approvals on desktop: ${hostError(error)}`);
      return null;
    }
  }

  private async readLocal(): Promise<Loaded | null> {
    const host = this.host();
    if (!host || this.lemon.service.status !== "connected") return null;
    await this.configure(false);
    let pending: Pending[];
    try {
      pending = await this.requests(host, { host: LOCAL });
    } catch (error) {
      this.lemon.log.line(`Approvals: ${hostError(error)}`);
      return null;
    }
    const rules: ApprovalRule[] = [];
    for (const state of this.lemon.service.stateList()) {
      if (!state.id) continue;
      try {
        const r = (await host.call("approval.rules", { workspace: state.id })) as {
          rules?: ApprovalRule[];
        };
        rules.push(...(r.rules ?? []));
      } catch (error) {
        this.lemon.log.line(`Approval rules: ${hostError(error)}`);
      }
    }
    return { pending, rules };
  }

  /** When a question was asked. A host of an older version does not say: then its first sight. */
  private readonly askedTimes = new Map<string, number>();
  private askedAt(origin: Origin, question: Question): number {
    if (question.asked) return question.asked;
    const key = `${origin.host}\n${question.id}`;
    let at = this.askedTimes.get(key);
    if (at === undefined) {
      at = this.now() + (origin.ahead ?? 0);
      this.askedTimes.set(key, at);
    }
    return at;
  }

  /**
   * The queue notification of a host on connecting, and one notification per session: for its
   * oldest request that nothing told the person of, and, once a request of the session was
   * answered or ended, for the oldest that still waits (section 6.7).
   */
  private announce(): void {
    const pending = this.loaded.pending;
    const before = this.waiting;
    this.waiting = new Map(pending.map((item) => [keyOf(item), sessionKey(item)]));
    const moved = new Set([...before].filter(([key]) => !this.waiting.has(key)).map(([, s]) => s));
    for (const [session, key] of this.notifying)
      if (!this.waiting.has(key)) this.notifying.delete(session);
    for (const seen of [this.told, this.announced])
      for (const key of seen) if (!this.waiting.has(key)) seen.delete(key);
    // The first look after connecting: what waits is announced once, together (section 8.6).
    for (const [host, connection] of [
      [LOCAL, this.lemon.service.client],
      [this.remote()?.id, this.remote()],
    ] as const) {
      if (!host || !connection || this.queueShownFor.get(host) === connection) continue;
      const waits = pending.filter((item) => item.host === host);
      if (host !== LOCAL && this.remote()?.link.state !== "connected") continue;
      this.queueShownFor.set(host, connection);
      for (const item of waits) this.told.add(keyOf(item));
      if (waits.length > 0) void this.showQueue(waits);
    }
    if (this.windowShowsRequests()) {
      for (const key of this.waiting.keys()) this.told.add(key);
      return;
    }
    const sessions = new Set<string>();
    // Oldest first: the first request of a session is the one its notification is for.
    for (const item of pending) {
      const session = sessionKey(item);
      const key = keyOf(item);
      if (item.away || sessions.has(session) || this.announced.has(key)) continue;
      if (this.told.has(key) && !moved.has(session)) continue;
      sessions.add(session);
      if (this.notifying.has(session)) continue;
      this.notifying.set(session, key);
      this.announced.add(key);
      this.told.add(key);
      void this.showNotification(item);
    }
  }

  /** Is the person looking at the session window? Then the card is enough. */
  private windowShowsRequests(): boolean {
    if (!vscode.window.state?.focused) return false;
    const groups = vscode.window.tabGroups?.all ?? [];
    return groups.some((group) =>
      group.tabs.some(
        (tab) =>
          tab.isActive &&
          tab.input instanceof vscode.TabInputWebview &&
          tab.input.viewType.endsWith("lemon.session"),
      ),
    );
  }

  private async showQueue(waits: readonly Pending[]): Promise<void> {
    const l10n = this.lemon.l10n;
    const open = l10n.t("approvals.queue.open");
    const [first] = waits;
    const away = first !== undefined && first.host !== LOCAL;
    const choice = await notify.info(
      l10n.t(away ? "approvals.queue.desktop" : "approvals.queue", { count: waits.length }),
      open,
    );
    if (choice !== open) return;
    // This computer's session is the one the window picks; desktop's has to be named.
    if (away)
      this.lemon.openWindow({
        selection: { host: first.host, session: sessionOf(first) },
        focus: "approval",
      });
    else this.lemon.openWindow();
  }

  private async showNotification(item: Pending): Promise<void> {
    const l10n = this.lemon.l10n;
    const info = this.sessionInfo(sessionOf(item), item.host);
    const { message, detail } = notification(l10n, item, info?.title, info?.number);
    const open = l10n.t("approvals.notify.open");
    const deny = l10n.t("approvals.notify.deny");
    const always = l10n.t("approvals.notify.always");
    const approve = l10n.t("approvals.notify.approve");
    // Always allow… where the card has it: not for a question, nor for a command no rule covers.
    const rule = item.kind === "approval" && item.approval.detail.words !== null;
    const buttons =
      item.kind === "approval" ? [open, deny, ...(rule ? [always] : []), approve] : [open];
    const choice = await notify.warning(`${message} · ${detail}`, ...buttons);
    const show = (focus: { request: string; alwaysAllow?: true }) =>
      this.lemon.openWindow({ selection: { host: item.host, session: sessionOf(item) }, focus });
    if (choice === open) show({ request: idOf(item) });
    else if (choice === approve) await this.decide(item, "allow");
    else if (choice === deny) await this.decide(item, "deny");
    else if (choice === always) {
      // VS Code keeps a notification after its request ended: no form opens for that one. With the
      // others the host itself says what happened.
      await this.refresh([item.host === LOCAL ? "local" : "desktop"]);
      if (this.waiting.has(keyOf(item))) show({ request: idOf(item), alwaysAllow: true });
      else void notify.info(l10n.t("approvals.gone"));
    }
  }

  /** Sends `approval.configure` to the local host: once per connection, and on every change. */
  async configure(changed: boolean): Promise<void> {
    const host = this.host();
    if (!host || this.lemon.service.status !== "connected") return;
    if (!changed && this.configuredFor === host) return;
    this.configuredFor = host;
    const alwaysAsk = vscode.workspace.getConfiguration().get<boolean>(ALWAYS_ASK, true) !== false;
    try {
      await host.call("approval.configure", { alwaysAsk, change: newChangeId() });
    } catch (error) {
      this.configuredFor = null;
      this.lemon.log.line(`approval.configure: ${hostError(error)}`);
    }
  }

  /** Runs a validated message on its host. Errors are shown; returns the host's result. */
  async run(message: ApprovalMessage): Promise<unknown> {
    const l10n = this.lemon.l10n;
    const remote = message.host === LOCAL ? null : this.remote();
    if (message.host !== LOCAL && remote?.id !== message.host) {
      void notify.warning(l10n.t("approvals.unsupported", { host: message.host }));
      return undefined;
    }
    const host = remote ? remote.client() : this.host();
    if (!host) return undefined;
    const { method, params } = methodOf(message);
    const change = this.changes.of(method, params);
    try {
      const result = await host.call(method, { ...params, change });
      // Desktop's events of this answer, without waiting for the next look.
      remote?.kick();
      return result;
    } catch (error) {
      void notify.warning(
        isAway(error)
          ? // An answer the link dropped with may have arrived: LEMON asks when desktop is back.
            l10n.t(sentOf(error) ? "approvals.uncertain" : "approvals.away")
          : l10n.t("approvals.failed", { reason: hostError(error) }),
      );
      return undefined;
    } finally {
      void this.refresh([remote ? "desktop" : "local"]);
    }
  }

  /** Decides an approval, or answers (allow) or dismisses (deny) a question. */
  async decide(item: Pending, decision: "allow" | "deny", reason?: string): Promise<void> {
    if (item.kind === "question") {
      if (decision === "deny") {
        await this.run({
          type: "answer",
          host: item.host,
          question: item.question.id,
          dismiss: true,
        });
      } else {
        await this.answer(item);
      }
      return;
    }
    const message: ApprovalMessage = {
      type: "approve",
      host: item.host,
      approval: item.approval.id,
      decision,
    };
    if (reason !== undefined && reason.trim() !== "") message.reason = reason.trim();
    await this.run(message);
  }

  /** The answer quick pick of a question: its options, a typed answer, or Dismiss. */
  async answer(item: Extract<Pending, { kind: "question" }>): Promise<void> {
    const l10n = this.lemon.l10n;
    const { question } = item;
    type Choice = vscode.QuickPickItem & { option?: number; typed?: true; dismiss?: true };
    const choices: Choice[] = [
      ...question.options.map((o, i) => ({
        label:
          o.value === question.default
            ? l10n.t("approvals.answer.default", { label: plain(o.label) })
            : plain(o.label),
        option: i,
      })),
      { label: l10n.t("approvals.answer.type"), typed: true as const },
      { label: l10n.t("approvals.answer.dismiss"), dismiss: true as const },
    ];
    const picked = await vscode.window.showQuickPick(choices, {
      title: l10n.t("approvals.answer.title", { question: plain(question.question) }),
      ignoreFocusOut: true,
    });
    if (!picked) return;
    if (picked.dismiss) {
      await this.run({ type: "answer", host: item.host, question: question.id, dismiss: true });
    } else if (picked.typed) {
      const text = await vscode.window.showInputBox({
        prompt: l10n.t("approvals.answer.prompt", { question: plain(question.question) }),
        ignoreFocusOut: true,
        validateInput: (v) => (v.length > MESSAGE_LIMITS.message ? " " : undefined),
      });
      if (text === undefined || text.trim() === "") return;
      await this.run({
        type: "answer",
        host: item.host,
        question: question.id,
        answer: text.trim(),
      });
    } else if (picked.option !== undefined) {
      await this.run({
        type: "answer",
        host: item.host,
        question: question.id,
        option: picked.option,
      });
    }
  }

  /** The request a command acts on: its argument's, or the one picked in a quick pick, oldest first. */
  async target(arg: unknown, verb: "approve" | "deny"): Promise<Pending | undefined> {
    const byId = (host: string, id: string) =>
      this.loaded.pending.find((p) => p.host === host && idOf(p) === id);
    if (arg instanceof PendingItem) return byId(arg.item.host, idOf(arg.item)) ?? arg.item;
    if (isObject(arg)) {
      const host = typeof arg.host === "string" ? arg.host : LOCAL;
      const id =
        typeof arg.approval === "string"
          ? arg.approval
          : typeof arg.question === "string"
            ? arg.question
            : undefined;
      if (id !== undefined) {
        await this.refresh();
        return byId(host, id);
      }
    }
    await this.refresh();
    const l10n = this.lemon.l10n;
    const items = oldestFirst(this.loaded.pending);
    if (items.length === 0) {
      void notify.info(l10n.t("approvals.pick.empty"));
      return undefined;
    }
    // From the palette, and from a key with no card on screen, the oldest request's title shows
    // first: nothing is decided unseen.
    const now = this.now();
    const picked = await vscode.window.showQuickPick(
      items.map((item) => ({
        label: itemLabel(item),
        description: itemDescription(l10n, item, now),
        item,
      })),
      {
        title:
          verb === "approve" ? l10n.t("approvals.pick.approve") : l10n.t("approvals.pick.deny"),
        ignoreFocusOut: true,
      },
    );
    return picked?.item;
  }

  async approveCommand(arg: unknown): Promise<void> {
    if (await pageTook(arg, "approve")) return;
    const item = await this.target(arg, "approve");
    if (item) await this.decide(item, "allow");
  }

  async denyCommand(arg: unknown): Promise<void> {
    if (await pageTook(arg, "deny")) return;
    const item = await this.target(arg, "deny");
    if (!item) return;
    if (item.kind === "question") {
      await this.decide(item, "deny");
      return;
    }
    const l10n = this.lemon.l10n;
    const reason = await vscode.window.showInputBox({
      title: l10n.t("approvals.deny.title", { title: titleOf(item) }),
      prompt: l10n.t("approvals.deny.prompt"),
      ignoreFocusOut: true,
      validateInput: (text) => reasonError(l10n, text),
    });
    if (reason === undefined) return;
    await this.decide(item, "deny", reason);
  }

  private ruleOf(arg: unknown): ApprovalRule | undefined {
    if (arg instanceof RuleItem) return arg.rule;
    const id =
      isObject(arg) && typeof arg.id === "string"
        ? arg.id
        : typeof arg === "string"
          ? arg
          : undefined;
    return (
      this.loaded.rules.find((r) => r.id === id) ??
      (isObject(arg) ? (parseRule(arg) ?? undefined) : undefined)
    );
  }

  async editRule(arg: unknown): Promise<void> {
    const rule = this.ruleOf(arg);
    if (!rule) return;
    const l10n = this.lemon.l10n;
    let match = rule.match;
    if ("commandPrefix" in match || "pathGlob" in match) {
      const kind = match;
      const text = await vscode.window.showInputBox({
        prompt:
          "commandPrefix" in kind ? l10n.t("approvals.edit.words") : l10n.t("approvals.edit.glob"),
        value: "commandPrefix" in kind ? kind.commandPrefix.join(" ") : kind.pathGlob,
        ignoreFocusOut: true,
        validateInput: (v) =>
          parseMatch(kind, v)
            ? undefined
            : "commandPrefix" in kind
              ? l10n.t("approvals.edit.badWords")
              : l10n.t("approvals.edit.badGlob"),
      });
      if (text === undefined) return;
      const parsed = parseMatch(kind, text);
      if (!parsed) return;
      match = parsed;
    }
    const agents: (vscode.QuickPickItem & { agent: ApprovalRule["agent"] })[] = [
      { label: toolLabel(l10n, "claude-code"), agent: "claude-code" },
      { label: toolLabel(l10n, "codex"), agent: "codex" },
      { label: l10n.t("approvals.rule.all"), agent: "*" },
    ].map((a) => ({ ...a, picked: a.agent === rule.agent })) as (vscode.QuickPickItem & {
      agent: ApprovalRule["agent"];
    })[];
    agents.sort((a, b) => Number(b.agent === rule.agent) - Number(a.agent === rule.agent));
    const agent = await vscode.window.showQuickPick(agents, {
      title: l10n.t("approvals.edit.agent"),
      ignoreFocusOut: true,
    });
    if (!agent) return;
    let session = rule.session;
    if (rule.session !== null) {
      const scopes = [
        { label: l10n.t("approvals.edit.one", { session: rule.session }), session: rule.session },
        { label: l10n.t("approvals.edit.every"), session: null },
      ];
      const scope = await vscode.window.showQuickPick(scopes, {
        title: l10n.t("approvals.edit.scope"),
        ignoreFocusOut: true,
      });
      if (!scope) return;
      session = scope.session;
    }
    const edited: ApprovalRule = { ...rule, match, agent: agent.agent, session };
    const saved = await this.run({ type: "saveRule", host: LOCAL, rule: edited });
    if (saved) {
      void notify.info(l10n.t("approvals.saved", { rule: matchLabel(l10n, edited) }));
    }
  }

  async removeRule(arg: unknown): Promise<void> {
    const rule = this.ruleOf(arg);
    if (!rule) return;
    const removed = await this.run({ type: "removeRule", host: LOCAL, rule: rule.id });
    if (removed) {
      void notify.info(
        this.lemon.l10n.t("approvals.removed", { rule: matchLabel(this.lemon.l10n, rule) }),
      );
    }
  }

  dispose(): void {
    this.disposed = true;
    this.emitter.dispose();
  }
}

// ------------------------------------------------------------------------ the tree view

/** The longest request a row of APPROVALS shows after its time (section 6.7). */
export const ROW_ASK_MAX = 40;

export class PendingItem extends vscode.TreeItem {
  constructor(
    readonly item: Pending,
    l10n: L10n,
    now: number,
    /** The number of its session's newest episode, as the session's row has it. */
    sessionNumber?: number | null,
  ) {
    const agent = item.kind === "approval" ? item.approval.tool : item.tool;
    const tool = who(l10n, agent, item.host);
    const time = waited(now - since(item));
    // Native tree rows have one line, which VS Code cuts at its end: in a narrow side bar, and
    // for the inline Approve and Deny of the selected row. So the time comes first, where nothing
    // cuts it (P2-10), then what is asked; the risk is the row's icon (the globe of a network
    // command) and the tooltip's words, and the tooltip gives the whole request.
    super(`${time} · ${clip(itemLabel(item), ROW_ASK_MAX)}`, vscode.TreeItemCollapsibleState.None);
    const sentence = itemSentence(l10n, item, now);
    const context = itemContext(l10n, item);
    this.id = `${item.host}/${idOf(item)}`;
    this.description = item.away ? `${l10n.t("approvals.item.away")} · ${tool}` : tool;
    const [asks, ...about] = context;
    this.tooltip = `${sentence}\n${[agentNumber(l10n, asks!, sessionNumber), ...about].join(" · ")}`;
    // It stands for the label and the description, which a screen reader then does not read.
    this.accessibilityInformation = { label: [sentence, ...context].join(", ") };
    const signal = item.kind === "approval" ? item.approval.risk[0] : undefined;
    this.iconPath = item.away
      ? new vscode.ThemeIcon("debug-disconnect")
      : signal
        ? new vscode.ThemeIcon(KIND_ICON[signal.kind])
        : agent === "claude-code" || agent === "codex" || agent === "cursor"
          ? agentIcon(agent, "waiting")
          : new vscode.ThemeIcon(item.kind === "question" ? "question" : "shield");
    // While its host is away it cannot be answered: the row has no inline Approve and Deny.
    this.contextValue =
      (item.kind === "approval" ? "lemon.approval" : "lemon.question") + (item.away ? ".away" : "");
    // The row opens the session that is waiting, on its request card.
    this.command = {
      command: "lemon.openSessionWindow",
      title: l10n.t("tree.open"),
      arguments: [
        {
          selection: { host: item.host, session: sessionOf(item) },
          focus: { request: idOf(item) },
        },
      ],
    };
  }
}

export class RulesNode extends vscode.TreeItem {
  constructor(count: number, l10n: L10n) {
    super(l10n.t("approvals.rules", { count }), vscode.TreeItemCollapsibleState.Collapsed);
    this.id = "lemon.approvals.rules";
    this.iconPath = new vscode.ThemeIcon("law");
    this.contextValue = "lemon.rules";
  }
}

export class RuleItem extends vscode.TreeItem {
  constructor(
    readonly rule: ApprovalRule,
    l10n: L10n,
  ) {
    super(matchLabel(l10n, rule), vscode.TreeItemCollapsibleState.None);
    this.id = `rule/${rule.id}`;
    this.description = ruleDescription(l10n, rule);
    this.tooltip = `${rule.toolName} · ${this.description}`;
    this.iconPath = new vscode.ThemeIcon("check-all");
    this.contextValue = "lemon.rule";
  }
}

type Node = PendingItem | RulesNode | RuleItem;

export class ApprovalsTree implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  /** The last root it served, as the Sessions and Decisions trees keep it (./tree.ts). */
  served: TreeServed | undefined;

  constructor(
    private readonly approvals: Approvals,
    private readonly l10n: L10n,
  ) {}

  refresh(): void {
    this.emitter.fire(undefined);
  }

  getTreeItem(node: Node): vscode.TreeItem {
    return node;
  }

  getChildren(node?: Node): Node[] {
    if (node instanceof RulesNode) {
      return [...this.approvals.rules]
        .sort((a, b) => a.created - b.created || a.id.localeCompare(b.id))
        .map((rule) => new RuleItem(rule, this.l10n));
    }
    if (node) return [];
    const pending = this.approvals.pending;
    this.served = { seq: (this.served?.seq ?? 0) + 1, language: this.l10n.language };
    // No request and no rule: the view's welcome text shows (`viewsWelcome`).
    if (pending.length === 0 && this.approvals.rules.length === 0) return [];
    const now = Date.now();
    return [
      ...pending.map((item) => {
        const session = this.approvals.sessionInfo(sessionOf(item), item.host);
        return new PendingItem(item, this.l10n, now, session?.number);
      }),
      new RulesNode(this.approvals.rules.length, this.l10n),
    ];
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

// ---------------------------------------------------------------------- the status bar

/** A single status item names approvals and questions separately. */
export function requestText(l10n: L10n, approvals: number, questions: number): string {
  return [
    ...(approvals ? [`$(shield) ${l10n.t("statusbar.approval", { count: approvals })}`] : []),
    ...(questions ? [`$(question) ${l10n.t("statusbar.question", { count: questions })}`] : []),
  ].join(" · ");
}

// ----------------------------------------------------------------------------- register

let active: Approvals | null = null;
let activeTree: ApprovalsTree | null = null;

/** The approvals of this window, for the session window (slice S2) and tests. */
export function activeApprovals(): Approvals | null {
  return active;
}

/** The `APPROVALS` tree of this window, for the screenshot tests. */
export function activeApprovalsTree(): ApprovalsTree | null {
  return activeTree;
}

/**
 * Answers a webview message of section 23.3 (`approve`, `saveRule`, `removeRule`, `answer`), for the
 * session window. Returns false for a message that is not one of them or does not validate.
 */
export async function handleApprovalMessage(raw: unknown): Promise<boolean> {
  const message = parseApprovalMessage(raw);
  if (!message || !active) return false;
  await active.run(message);
  return true;
}

export function registerApprovals(lemon: Lemon): vscode.Disposable[] {
  const approvals = new Approvals(lemon);
  active = approvals;
  const tree = new ApprovalsTree(approvals, lemon.l10n);
  activeTree = tree;
  const view = vscode.window.createTreeView(APPROVALS_VIEW, { treeDataProvider: tree });
  const title = bindLocalizedTitle(lemon.l10n, view, "view.approvals");
  const render = () => {
    const count = approvals.pending.length;
    view.badge =
      count > 0 ? { value: count, tooltip: lemon.l10n.t("approvals.queue", { count }) } : undefined;
    tree.refresh();
  };

  // The waiting times tick while the view shows a request.
  const ticker = setInterval(() => {
    if (view.visible && approvals.pending.length > 0) tree.refresh();
  }, 1000);
  // A language change shows at once from what is loaded, then again from a fresh read.
  const language = lemon.l10n.onDidChange(() => {
    approvals.relocalize();
    void approvals.refresh().then(render, render);
  });

  return [
    approvals,
    title,
    view,
    tree,
    approvals.onDidChange(render),
    lemon.service.onDidChange(() => void approvals.refresh(["local"])),
    onDidChangeRemote(() => approvals.remoteChanged()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(ALWAYS_ASK)) void approvals.configure(true);
    }),
    vscode.commands.registerCommand("lemon.approve", (arg?: unknown) =>
      approvals.approveCommand(arg),
    ),
    vscode.commands.registerCommand("lemon.deny", (arg?: unknown) => approvals.denyCommand(arg)),
    vscode.commands.registerCommand("lemon.editRule", (arg?: unknown) => approvals.editRule(arg)),
    vscode.commands.registerCommand("lemon.removeRule", (arg?: unknown) =>
      approvals.removeRule(arg),
    ),
    new vscode.Disposable(() => {
      clearInterval(ticker);
      language.dispose();
      if (active === approvals) active = null;
      if (activeTree === tree) activeTree = null;
    }),
  ];
}
