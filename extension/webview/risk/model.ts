// What the risk chips and the RISK region show, as pure functions of the signals (docs/extension.md
// section 16.3). No React and no DOM here: the components only draw what these return.
import type { RiskCount, RiskSignal } from "../../src/shared/session";
import { timeOfDay } from "../../src/shared/time";
import { currentLanguage, t, tc } from "../l10n";

export type Kind = RiskSignal["kind"];
export type Severity = RiskSignal["severity"];

/**
 * The kinds in the order of section 16.1, the one order of the RISK rows and of the chips on every
 * screen, whatever order the signals came in (N5-P2-31).
 */
export const KINDS: readonly Kind[] = [
  "outside-write",
  "mass-delete",
  "network",
  "secret",
  "force",
  "dependencies",
];

/** A kind's place in `KINDS`; a kind this build does not know goes last. */
function kindRank(kind: Kind): number {
  const at = KINDS.indexOf(kind);
  return at === -1 ? KINDS.length : at;
}

/**
 * The codicon of a kind (section 16.3: `$(globe) Network`, `$(warning) Outside the repository`,
 * `$(file) Changes package.json and package-lock.json`, ...).
 */
export const KIND_ICON: Readonly<Record<Kind, string>> = {
  network: "globe",
  "outside-write": "warning",
  "mass-delete": "error",
  force: "error",
  secret: "key",
  dependencies: "file",
};

/** The kinds the "None seen" sentence speaks for: writes outside, a mass delete, a push. */
const CLEAR: readonly { kind: Kind; letter: string }[] = [
  { kind: "outside-write", letter: "o" },
  { kind: "mass-delete", letter: "d" },
  { kind: "force", letter: "f" },
];

/** Newest first; the ID breaks a tie so the order never flickers. */
export function newestFirst(signals: readonly RiskSignal[]): RiskSignal[] {
  return [...signals].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

const rank = (s: Severity) => (s === "danger" ? 0 : 1);

/** Danger before warn, then newest first. */
export function mostSevereFirst(signals: readonly RiskSignal[]): RiskSignal[] {
  return [...signals].sort(
    (a, b) => rank(a.severity) - rank(b.severity) || b.at - a.at || a.id.localeCompare(b.id),
  );
}

/** The signals of one call or session once each: the same ID is one signal (section 16.2). */
export function unique(signals: readonly RiskSignal[]): RiskSignal[] {
  const seen = new Set<string>();
  const out: RiskSignal[] = [];
  for (const signal of signals) {
    if (seen.has(signal.id)) continue;
    seen.add(signal.id);
    out.push(signal);
  }
  return out;
}

export function severityWord(severity: Severity): string {
  return t(`risk.severity.${severity}`);
}

/** The words on a chip: `Network`, `Outside the repository`, or the signal's own sentence. */
export function chipWord(signal: Pick<RiskSignal, "kind" | "text">): string {
  return signal.kind === "network" || signal.kind === "outside-write"
    ? t(`risk.chip.${signal.kind}`)
    : tc(signal.text);
}

/** The rule's sentence of section 16.1 for a kind. */
export function ruleText(kind: Kind): string {
  return t(`risk.rule.${kind}`);
}

/** The tooltip of a chip: what was found, the rule that found it and how serious it is. */
export function chipTooltip(signal: RiskSignal): string {
  return t("risk.chip.tooltip", {
    text: tc(signal.text),
    rule: ruleText(signal.kind),
    severity: severityWord(signal.severity),
  });
}

/** One chip: the signals of one kind and severity, shown once with a count. */
export interface Chip {
  key: string;
  head: RiskSignal;
  signals: RiskSignal[];
  word: string;
  title: string;
}

/**
 * What the host says of the risks of a session (section 16.3). `all`: it looked at the whole session.
 * `reading`: it still looks at events of it. `newest`: an older host says nothing of it, and the
 * signals are those of the events that are here.
 */
export type Known = "all" | "reading" | "newest";

export function knownOf(risks: readonly RiskCount[] | null | undefined): Known {
  if (risks) return "all";
  return risks === null ? "reading" : "newest";
}

/**
 * The chips of a row, a session or an approval: one per kind and severity, the worst first, with
 * the newest signal as the head. Two chips of one kind never repeat; the count says how many
 * risks of the kind there are, as the RISK region counts them.
 */
export function chipsOf(signals: readonly RiskSignal[]): Chip[] {
  const groups = new Map<string, RiskSignal[]>();
  for (const signal of mostSevereFirst(unique(signals))) {
    const key = `${signal.kind}/${signal.severity}`;
    const list = groups.get(key);
    if (list) list.push(signal);
    else groups.set(key, [signal]);
  }
  const chips: Chip[] = [];
  for (const [key, list] of groups) {
    const head = list[0];
    if (!head) continue;
    const word = chipWord(head);
    const risks = rowsOf(list).map((row) => row.head);
    const title =
      risks.length === 1
        ? chipTooltip(head)
        : [chipTooltip(head), ...risks.slice(1, 6).map((s) => tc(s.text))].join("\n") +
          (risks.length > 6 ? `\n${t("risk.chip.more", { count: risks.length - 6 })}` : "");
    chips.push({
      key,
      head,
      signals: list,
      word: risks.length > 1 ? t("risk.chip.grouped", { word, count: risks.length }) : word,
      title,
    });
  }
  return chips.sort(
    (a, b) =>
      kindRank(a.head.kind) - kindRank(b.head.kind) ||
      rank(a.head.severity) - rank(b.head.severity),
  );
}

/** The worst risk of a session (danger before warn, then the kind order): the mark's border shows it. */
export function worstOf(risks: readonly RiskCount[]): RiskCount | undefined {
  return [...risks].sort((a, b) => rank(a.severity) - rank(b.severity))[0];
}

/** `<n> signals`. */
export function countText(count: number): string {
  return t("risk.region.count", { count });
}

/** A plain `git push` is a network command (section 16.1), and a push all the same. */
const PUSH = /\bgit\b[^|;&\n]*\spush\b/;

/**
 * What LEMON looked for and did not see: the kinds that raised nothing. It says what was seen, never
 * that nothing happened: a command can write where no rule and no look reaches (section 16.1).
 */
export function clearText(signals: readonly RiskSignal[]): string {
  const raised = new Set(signals.map((s) => s.kind));
  if (signals.some((s) => s.kind === "network" && PUSH.test(s.command ?? ""))) raised.add("force");
  const letters = CLEAR.filter((c) => !raised.has(c.kind))
    .map((c) => c.letter)
    .join("");
  return letters === "" ? "" : t(`risk.clear.${letters}`);
}

/**
 * `11:07 PM`: the time of day of a signal, as the header and the prompt's heading write a time. The
 * time since the episode started (`05:30`) read as a time of day beside them (N5-P2-24).
 */
export function timeOf(at: number): string {
  return timeOfDay(at, currentLanguage());
}

/** What the RISK region knows of the requests behind the signals. */
export interface RowOptions {
  /** The approvals still waiting: their signals read `waits for you`. */
  pending: ReadonlySet<string>;
  /** The approvals the person declined, with when they declined each (N4-P2-6). */
  declined?: ReadonlyMap<string, number>;
  /** The events of the calls that have not ended: what they do is not done yet. */
  open?: ReadonlySet<number>;
}

/** One row of the RISK region: the newest signal and the others it stands for. */
export interface RiskRow {
  key: string;
  head: RiskSignal;
  signals: RiskSignal[];
}

/**
 * The rows of the RISK region in the kind order of section 16.1, newest first within a kind
 * (N5-P2-31). The signals of requests for one command (or one path) of one kind are one row: a
 * request the agent asked again is one risk, not one row per request (N4-P2-6). A signal an event
 * raised keeps a row of its own, which shows its event. `count` of host/src/risk/session.rs makes the
 * same rows for the header and the session list.
 */
export function rowsOf(signals: readonly RiskSignal[]): RiskRow[] {
  const rows: RiskRow[] = [];
  const byRequest = new Map<string, RiskRow>();
  for (const signal of newestFirst(unique(signals))) {
    if (signal.approval === null) {
      rows.push({ key: signal.id, head: signal, signals: [signal] });
      continue;
    }
    const what =
      signal.command ?? signal.path ?? `${signal.text.code} ${JSON.stringify(signal.text.args)}`;
    const key = `${signal.kind} ${what}`;
    const row = byRequest.get(key);
    if (row) row.signals.push(signal);
    else {
      const added = { key, head: signal, signals: [signal] };
      byRequest.set(key, added);
      rows.push(added);
    }
  }
  return rows.sort((a, b) => kindRank(a.head.kind) - kindRank(b.head.kind));
}

/**
 * The words of a row: `Network command waits for you` while one of its requests waits; once the
 * person declined every one of them, the risk and when (`Network command: npm install date-fns@4,
 * declined at 00:42`, and how many times when they declined it more than once); else the newest
 * signal's own row (`Read .env at 00:52`, and `Reads .env` until the call has ended).
 */
export function rowWords(row: RiskRow, options: RowOptions): string {
  const { head, signals } = row;
  if (signals.some((signal) => signal.approval !== null && options.pending.has(signal.approval)))
    return t(`risk.waits.${head.kind}`);
  const declined = signals.map((signal) =>
    signal.approval === null ? undefined : options.declined?.get(signal.approval),
  );
  if (declined.every((at) => at !== undefined)) {
    const at = Math.max(...(declined as number[]));
    return t("risk.declined", {
      text: tc(head.text),
      time: timeOf(at),
      count: signals.length,
    });
  }
  return rowText(head, options);
}

/** The row of the RISK region: `Network command waits for you`, `Read .env at 00:52`. */
export function rowText(signal: RiskSignal, options: RowOptions): string {
  if (signal.approval !== null && options.pending.has(signal.approval)) {
    return t(`risk.waits.${signal.kind}`);
  }
  const declinedAt = signal.approval === null ? undefined : options.declined?.get(signal.approval);
  if (declinedAt !== undefined)
    return t("risk.declined", {
      text: tc(signal.text),
      time: timeOf(declinedAt),
      count: 1,
    });
  if (signal.event !== null && options.open?.has(signal.event)) return tc(signal.text);
  const args = { ...signal.text.args, time: timeOf(signal.at) };
  const key = `risk.at.${signal.text.code.replace(/^risk\./, "")}`;
  const text = t(key, args);
  // A code this build does not know: the host's own sentence and the time.
  return text === key ? t("risk.at.other", { text: tc(signal.text), time: args.time }) : text;
}
