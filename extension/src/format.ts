// Labels and ages shown in views, lenses and the status bar. Pure.
import type { Actor, Coded, Confidence, Session, VerificationState } from "./shared/journal";
import type { Language } from "./shared/l10n";
import { plainLine } from "./window/plainLine";

export const ACTOR_NAMES: Record<Actor, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  person: "You",
  git: "Git",
  other: "Agent",
};

/** Theme color ids contributed by the manifest. */
export const ACTOR_COLORS: Record<Actor, string> = {
  "claude-code": "lemon.claudeCode",
  codex: "lemon.codex",
  cursor: "lemon.cursor",
  person: "lemon.person",
  git: "lemon.git",
  other: "lemon.git",
};

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export function actorName(actor: Actor): string {
  return ACTOR_NAMES[actor];
}

export function isAgent(actor: Actor): boolean {
  return actor !== "person" && actor !== "git";
}

/** `just now`, `5 min ago`, `3 h ago`, `yesterday`, `4 days ago`, then `YYYY-MM-DD`. */
export function relativeAge(at: number, now: number): string {
  const diff = Math.max(0, now - at);
  if (diff < 45_000) return "just now";
  if (diff < HOUR) return `${Math.max(1, Math.floor(diff / MINUTE))} min ago`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} h ago`;
  const days = Math.floor(diff / DAY);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return isoDate(at);
}

/** `12s`, `4m 12s`, `1h 5m`, `2d 3h`. */
export function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (total < 3600) return `${minutes}m ${total % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function isoDate(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** `Today`, `Yesterday` or the date of the local day. */
export function dayLabel(at: number, now: number): string {
  const day = isoDate(at);
  if (day === isoDate(now)) return "Today";
  if (day === isoDate(now - DAY)) return "Yesterday";
  return day;
}

export function verificationLabel(state: VerificationState): string {
  switch (state) {
    case "passed":
      return "✓ checks passed";
    case "failed":
      return "✕ checks failed";
    case "stale":
      return "checks outdated";
    default:
      return "not verified";
  }
}

/** Cut a text to `max` characters with an ellipsis. */
export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : flat.slice(0, Math.max(0, max - 1)) + "…";
}

/** `by <command>` for a change found after a command (section 5.8), the command cut to 30 characters. */
export function byCommand(command: string): string {
  return `by ${clip(command, 30)}`;
}

/** What the editor surfaces need of the extension's localizer (section 6.13): `L10n` is one. */
export interface Localizer {
  t(key: string, args?: Record<string, string | number>): string;
  coded(coded: Coded): string;
  /** The language of its words: `L10n` names it; a stand-in that names none speaks no one language. */
  readonly language?: Language;
}

const ACTOR_KEYS: Record<Actor, string> = {
  "claude-code": "editor.actor.claudeCode",
  codex: "editor.actor.codex",
  cursor: "editor.actor.cursor",
  person: "editor.actor.person",
  git: "editor.actor.git",
  other: "editor.actor.other",
};

/** The agents whose names the catalog has under `window.tool.<tool>`. */
const NAMED_TOOLS: readonly string[] = ["claude-code", "codex", "cursor"];

/**
 * The tool of a session in the chosen language: the catalog's name of an agent, else the label
 * an other session was sent with (section 3.1), shown as it is.
 */
/**
 * The title the host gives the session that holds the MCP calls no session owns
 * (`host/src/mcp/store.rs` UNLINKED_TITLE). The host names it in English, so the extension says it
 * in the person's language, as the map names the host's smaller folders (K4-3).
 */
export const UNLINKED_TITLE = "Unlinked MCP calls";

/**
 * Text for a VS Code surface that wraps by itself (a toast, an input box prompt): VS Code lets a
 * line of Korean break between any two syllables (`네트워 | 크`), so a word joiner (U+2060) is put
 * between the syllables of each Hangul word and a line breaks at the spaces (K4-2). Other text is
 * returned as it is.
 */
export function keepWords(text: string): string {
  return text.replace(/(?<=[가-힣])(?=[가-힣])/g, "\u2060");
}

/** How wide a text is, in the columns of a terminal: a Korean or Chinese character takes two. */
export function columns(text: string): number {
  let width = 0;
  for (const character of text) width += /[\u1100-\u11ff\u2e80-\uffdc]/.test(character) ? 2 : 1;
  return width;
}

/**
 * The title of a session, an episode or a Run in plain words (section 6.4): a person or an agent
 * wrote it, often in Markdown, and a row, a tooltip or a notification draws no marks.
 */
export function plainTitle(title: string): string {
  return plainLine(title) || title;
}

/**
 * The title of a session or an episode in plain words. The person's and Git's have one of the
 * host's own (`Your edits`, `Your decisions`, `Commits`, `Revert #14`), said in the person's
 * language. The session window's `titleWords` (webview/session/hostWords.ts) reads the same forms.
 */
export function titleWords(
  l: Pick<Localizer, "t">,
  { actor, title }: Pick<Session, "actor" | "title">,
): string {
  if (actor !== "person" && actor !== "git") return sessionTitle(l, title);
  if (title === "Your edits") return l.t("title.edits");
  if (title === "Your decisions") return l.t("title.decisions");
  if (title === "Commits") return l.t("title.commits");
  const [, session, run, of] =
    /^Revert (?:session: (.*)|Run #(\d+)|(#\d+|this change))$/s.exec(title) ?? [];
  if (session !== undefined) return l.t("title.revertSession", { title: plainTitle(session) });
  if (run) return l.t("title.revertRun", { number: run });
  const [, files, path, several] =
    /^Revert (?:(\d+) files?|edits in (.*)) from (\d+) episodes$/s.exec(title) ?? [];
  if (several) {
    const episodes = l.t("title.episodes", { count: Number(several) });
    return files
      ? l.t("title.revertFiles", { count: Number(files), episodes })
      : l.t("title.revertEdits", { path: path!, episodes });
  }
  if (of) return l.t("title.revert", { of: of === "this change" ? l.t("title.thisChange") : of });
  return plainTitle(title);
}

/**
 * An agent with the number of an episode, `Claude Code #14`, or alone without one. `#14` is the
 * number of an episode in every view (section 3.1), never the ID of a session.
 */
export function agentNumber(
  l: Pick<Localizer, "t">,
  agent: string,
  number: number | null | undefined,
): string {
  return typeof number === "number" ? l.t("title.untitled", { agent, number }) : agent;
}

/** What names a session: its title, else its agent with the number of its newest episode. */
export function sessionName(
  l: Localizer,
  session: Pick<Session, "actor" | "tool" | "title" | "number"> | undefined,
): string {
  if (!session) return actorLabel(l, "other");
  return titleWords(l, session) || agentNumber(l, writerName(l, session), session.number);
}

/**
 * Who worked in a session or an episode, beside its title: the person, Git or the agent, and
 * another tool by its own label.
 */
export function writerName(l: Localizer, { actor, tool }: { actor: Actor; tool?: string }): string {
  return actor === "person" ? l.t("changes.actor.person") : actorLabel(l, actor, tool);
}

/**
 * A session's title as the person reads it: in plain words, and the host's own ones translated: the
 * session of unlinked MCP calls, one without a prompt yet and one known by its telemetry alone.
 */
export function sessionTitle(l: Pick<Localizer, "t">, title: string): string {
  if (title === UNLINKED_TITLE) return l.t("common.session.unlinked");
  const [, id, service] = /^(?:Session ([0-9a-f]{8})|Telemetry from (\S+))$/.exec(title) ?? [];
  if (id) return l.t("title.session", { id });
  if (service) return l.t("title.telemetry", { name: service });
  return plainTitle(title);
}

export function toolName(l: Pick<Localizer, "t">, tool: string): string {
  return NAMED_TOOLS.includes(tool) ? l.t(`window.tool.${tool}`) : tool;
}

/** The tools of sessions that no tool named: LEMON's own of unlinked MCP calls, and none at all. */
const NO_LABELS: readonly string[] = ["", "mcp", "other", "unknown"];

/**
 * The label a tool that sends its events gave itself (`budget-bot`, section 3.1), on one line; null
 * for every other actor and for a session no tool named. The one rule for it: what names a writer,
 * here and in the pages, says this label before its own word for `other`.
 */
export function ownLabel(actor: string, tool: string | null | undefined): string | null {
  const label = clip(tool ?? "", 60);
  return actor !== "other" || NO_LABELS.includes(label) ? null : label;
}

/** `actorName` in the chosen language; an external tool by its own label, when `tool` says it. */
export function actorLabel(l: Localizer, actor: Actor, tool?: string | null): string {
  const label = ownLabel(actor, tool);
  return label === null ? l.t(ACTOR_KEYS[actor]) : toolName(l, label);
}

/** `relativeAge` in the chosen language. */
export function ageLabel(l: Localizer, at: number, now: number): string {
  const diff = Math.max(0, now - at);
  if (diff < 45_000) return l.t("editor.age.now");
  if (diff < HOUR)
    return l.t("editor.age.minutes", { count: Math.max(1, Math.floor(diff / MINUTE)) });
  if (diff < DAY) return l.t("editor.age.hours", { count: Math.floor(diff / HOUR) });
  const days = Math.floor(diff / DAY);
  if (days === 1) return l.t("editor.age.yesterday");
  if (days < 7) return l.t("editor.age.days", { count: days });
  return isoDate(at);
}

/** `verificationLabel` in the chosen language. */
export function verifyLabel(l: Localizer, state: VerificationState): string {
  return l.t(`editor.verify.${state}`);
}

/** `by <command>` for a change found after a command, the command cut to 30 characters. */
export function byCommandLabel(l: Localizer, command: string): string {
  return l.t("editor.lens.by", { command: clip(command, 30) });
}

/**
 * The mark a CodeLens adds for a confidence (section 6.9): `Likely 82%` or `by command`, nothing
 * for Exact (section 18). Unattributed blocks have their own lens.
 */
export function confidenceMark(l: Localizer, confidence: Confidence | null | undefined): string {
  if (!confidence) return "";
  if (confidence.level === "likely" && confidence.percent !== null) {
    return l.t("editor.lens.likely", { percent: confidence.percent });
  }
  if (confidence.level === "command") return l.t("editor.lens.byCommand");
  return "";
}

/** The name of a level for the hover and the lists: `Exact`, `Likely, 82%`, `By command`, `Unattributed`. */
export function confidenceName(l: Localizer, confidence: Confidence): string {
  if (confidence.level === "likely") {
    return l.t("editor.confidence.likely", { percent: confidence.percent ?? 0 });
  }
  return l.t(`editor.confidence.${confidence.level}`);
}
