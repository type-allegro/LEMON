// Event latency (docs/extension.md section 5.5): the time from what an agent did to the row on the
// screen. `LEMON: Show Event Latency` writes p50, p95 and the maximum per source and the newest
// samples to the output channel and offers them as JSON.
//
// Events enter through `track` when the watch loop merges them. A sample is taken when the window
// says it painted them (`rendered`, the webview message of section 23), once per event: a command is
// stored when it starts, and its end is a later version of the same event. What came while the
// window was covered or showed another session waited for the person, not for LEMON: no sample.
// Until a webview reports, the contract 1 views stand for the window: `renderedViews` stamps the
// events once their state has been merged and the views have been told.
import { appendFileSync, writeFileSync } from "node:fs";
import * as vscode from "vscode";
import type { Lemon } from "./extension";
import { notify } from "./notify";
import { rowless } from "./shared/rows";

export const LATENCY_COMMANDS = ["lemon.showLatency"] as const;

export const SOURCES = ["hook", "driven", "transcript", "mcp", "vscode", "terminal"] as const;
export type LatencySource = (typeof SOURCES)[number];

/** The newest samples kept. */
export const MAX_SAMPLES = 2000;
/** The newest samples the command prints. */
export const PRINTED = 50;
/** An event nobody showed for this long is forgotten (the window was not open). */
export const PENDING_MS = 60_000;
const PENDING_MAX = 5000;

/** One event from the moment it happened to the moment it was painted. */
export interface LatencySample {
  id: number;
  /** Of the version the window got first. */
  seq: number;
  source: LatencySource;
  /** The event's own `at`: the hook's time, or the host's receive time for a stream or transcript. */
  eventAt: number;
  renderedAt: number;
  latencyMs: number;
}

/** The fields of a journal event that name it and decide its source. */
export interface TrackedEvent {
  id: number;
  seq: number;
  at: number;
  actor: string;
  /** Contract 2 events name their session. */
  session?: number | undefined;
  detail: { kind: string; [field: string]: unknown };
  summaryCode?: { code: string } | null | undefined;
}

const MCP_TOOLS = new Set([
  "report_step",
  "note_assumption",
  "ask_decision",
  "get_decisions",
  "get_code_flow",
  "why_line",
  "recent_changes",
  "impact_of",
  "request_approval",
]);

/**
 * Which channel brought an event (section 5.5). `origin` is the `origin` of the event's session
 * when the host sent it (contract 2); a contract 1 host sends none, and every agent event then
 * came from a hook.
 */
export function sourceOf(event: TrackedEvent, origin?: string): LatencySource {
  const d = event.detail;
  if (d.kind === "command" && typeof d.terminal === "string") return "terminal";
  if (event.actor === "person" || event.actor === "git") return "vscode";
  if (d.kind === "tool" && typeof d.name === "string") {
    // LEMON's MCP tools reach the host as `mcp__lemon__<tool>` (Claude Code) or by their own name.
    const parts = d.name.split("__");
    const tool = parts[parts.length - 1] ?? "";
    if (MCP_TOOLS.has(tool) && (parts.length === 1 || /lemon/i.test(parts[1] ?? ""))) return "mcp";
  }
  if (origin === "driven") return "driven";
  if (origin === "transcript" || origin === "import") return "transcript";
  return "hook";
}

/**
 * Whether an event has a row whose time says when LEMON could know of it: a token count and
 * telemetry have none, an edit LEMON found after a command (section 4.8) has the time of that
 * command, and a commit is told once HEAD has rested (section 4.3).
 */
function timed(event: TrackedEvent): boolean {
  const { detail } = event;
  if (detail.kind === "commit") return false;
  return !rowless(event) && !(detail.kind === "edit" && detail.via !== undefined);
}

/** The value at rank ceil(p/100 * n) of the sorted values (nearest rank), 0 for no values. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1] ?? 0;
}

export interface SourceSummary {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

interface Pending {
  workspace: string;
  session: number | undefined;
  id: number;
  seq: number;
  source: LatencySource;
  eventAt: number;
  since: number;
}

/** `L10n.t`: the text of an extension string in the chosen language. */
export type Translate = (key: string, args?: Readonly<Record<string, string | number>>) => string;

export interface LatencyOptions {
  /** `LEMON_LATENCY_LOG`: every sample is appended to this file as one JSON line. */
  file?: string | undefined;
  now?: () => number;
  append?: (file: string, text: string) => void;
}

export class LatencyLog {
  private readonly list: LatencySample[] = [];
  private pending: Pending[] = [];
  /** The events that were tracked, sampled or not. */
  private readonly tracked = new Set<string>();
  private webview = false;
  /** The session whose rows the window painted last, since when it was in front. */
  private shown = "";
  private readonly file: string | undefined;
  private readonly now: () => number;
  private readonly append: (file: string, text: string) => void;

  constructor(options: LatencyOptions = {}) {
    this.file = options.file ? options.file : undefined;
    this.now = options.now ?? Date.now;
    this.append = options.append ?? ((file, text) => appendFileSync(file, text));
  }

  /** Events the window will show, merged just now. A later version of an event is ignored. */
  track(
    workspace: string,
    events: readonly TrackedEvent[],
    originOf: (session: number) => string | undefined = () => undefined,
  ): void {
    const now = this.now();
    for (const event of events) {
      const key = `${workspace}:${event.id}`;
      if (this.tracked.has(key) || !timed(event)) continue;
      this.tracked.add(key);
      const origin = event.session === undefined ? undefined : originOf(event.session);
      this.pending.push({
        workspace,
        session: event.session,
        id: event.id,
        seq: event.seq,
        source: sourceOf(event, origin),
        eventAt: event.at,
        since: now,
      });
    }
    this.forget(now);
    if (this.tracked.size > 4 * MAX_SAMPLES) {
      const keep = [...this.tracked].slice(-2 * MAX_SAMPLES);
      this.tracked.clear();
      for (const key of keep) this.tracked.add(key);
    }
  }

  private forget(now: number): void {
    if (this.pending.length === 0) return;
    this.pending = this.pending.filter((p) => now - p.since <= PENDING_MS);
    if (this.pending.length > PENDING_MAX) this.pending = this.pending.slice(-PENDING_MAX);
  }

  /**
   * The webview painted the rows of `session` up to `last` at `at` (`{ type: "rendered" }`), in a
   * window that is in front since `front`. Returns the samples taken: none for the first frame of a
   * session, which shows what came before the person was there.
   */
  rendered(workspace: string, session: number, last: number, at: number, front = 0): number {
    this.webview = true;
    const painted = (p: Pending) =>
      p.workspace === workspace && p.session === session && p.seq <= last;
    this.pending = this.pending.filter((p) => p.since >= front);
    const shown = `${workspace}:${session}:${front}`;
    if (this.shown !== shown) {
      this.shown = shown;
      this.pending = this.pending.filter((p) => !painted(p));
      return 0;
    }
    return this.stamp(painted, at);
  }

  /** The contract 1 views were told about every merged event. Without effect once a webview reports. */
  renderedViews(at: number = this.now()): number {
    return this.webview ? 0 : this.stamp(() => true, at);
  }

  private stamp(shown: (p: Pending) => boolean, at: number): number {
    const taken: Pending[] = [];
    const rest: Pending[] = [];
    for (const p of this.pending) (shown(p) ? taken : rest).push(p);
    this.pending = rest;
    for (const p of taken) {
      this.add({
        id: p.id,
        seq: p.seq,
        source: p.source,
        eventAt: p.eventAt,
        renderedAt: at,
        latencyMs: at - p.eventAt,
      });
    }
    return taken.length;
  }

  private add(sample: LatencySample): void {
    this.list.push(sample);
    if (this.list.length > MAX_SAMPLES) this.list.splice(0, this.list.length - MAX_SAMPLES);
    if (this.file) {
      try {
        this.append(this.file, JSON.stringify(sample) + "\n");
      } catch {
        // A log that cannot be written never stops the window.
      }
    }
  }

  /** The samples, oldest first. */
  samples(): LatencySample[] {
    return [...this.list];
  }

  clear(): void {
    this.list.length = 0;
    this.pending = [];
    this.tracked.clear();
  }

  summary(): Record<LatencySource, SourceSummary> {
    const out = {} as Record<LatencySource, SourceSummary>;
    for (const source of SOURCES) {
      const values = this.list
        .filter((s) => s.source === source)
        .map((s) => s.latencyMs)
        .sort((a, b) => a - b);
      out[source] = {
        count: values.length,
        p50: percentile(values, 50),
        p95: percentile(values, 95),
        max: values.length > 0 ? (values[values.length - 1] ?? 0) : 0,
      };
    }
    return out;
  }

  /** The text of `LEMON: Show Event Latency`, in the language `t` speaks. */
  report(t: Translate): string {
    const summary = this.summary();
    const pad = (value: string | number, width: number) => String(value).padStart(width);
    const label = (source: LatencySource) => t(`latency.source.${source}`);
    const width = Math.max(11, ...SOURCES.map((s) => label(s).length + 1));
    const lines = [
      t("latency.title", { count: this.list.length }),
      `${t("latency.source").padEnd(width)}${pad(t("latency.count"), 6)}${pad("p50", 7)}${pad("p95", 7)}${pad(t("latency.max"), 7)}`,
    ];
    for (const source of SOURCES) {
      const s = summary[source];
      lines.push(
        s.count === 0
          ? `${label(source).padEnd(width)}${pad(0, 6)}${pad("-", 7)}${pad("-", 7)}${pad("-", 7)}`
          : `${label(source).padEnd(width)}${pad(s.count, 6)}${pad(s.p50, 7)}${pad(s.p95, 7)}${pad(s.max, 7)}`,
      );
    }
    const newest = this.list.slice(-PRINTED);
    lines.push(t("latency.newest", { count: newest.length }));
    for (const s of newest.reverse()) {
      lines.push(
        "  " +
          t("latency.sample", {
            seq: s.seq,
            source: label(s.source),
            event: new Date(s.eventAt).toISOString(),
            rendered: new Date(s.renderedAt).toISOString(),
            ms: s.latencyMs,
          }),
      );
    }
    return lines.join("\n");
  }

  /** The evidence file (`B02/latency.json`). */
  toJSON(): { summary: Record<LatencySource, SourceSummary>; samples: LatencySample[] } {
    return { summary: this.summary(), samples: this.samples() };
  }
}

/** `LEMON: Show Event Latency`. */
export function registerLatency(lemon: Lemon): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand("lemon.showLatency", async () => {
      const t: Translate = (key, args) => lemon.l10n.t(key, args);
      const latency = lemon.service.latency;
      lemon.log.line(latency.report(t));
      lemon.log.show();
      const save = t("latency.save");
      const choice = await notify.info(
        t("latency.message", { count: latency.samples().length }),
        save,
      );
      if (choice !== save) return;
      const target = await vscode.window.showSaveDialog({
        filters: { JSON: ["json"] },
        saveLabel: save,
      });
      if (!target) return;
      writeFileSync(target.fsPath, JSON.stringify(latency.toJSON(), null, 2) + "\n");
      lemon.log.line(t("latency.saved", { path: target.fsPath }));
    }),
  ];
}
