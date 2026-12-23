// Status bar items (docs/extension.md section 6.7), left side.
import * as vscode from "vscode";
import {
  itemLabel,
  LOCAL,
  requestText,
  sessionOf,
  since,
  type Approvals,
  type Pending,
} from "./approvals";
import { clip, plainTitle, sessionName, sessionTitle, toolName } from "./format";
import { keyLabels, type L10n } from "./l10n";
import {
  activeRisk,
  onDidChangeRisk,
  signalLink,
  STATUS_WINDOW_MS,
  statusLines,
  statusText,
  type Found,
} from "./risk";
import type { LemonService } from "./service";
import type { SessionRow, SessionWindowState } from "./shared/messages";
import { isRunning } from "./shared/running";
import type { RiskSignal } from "./shared/session";
import { runNamesOf, runNumber, runTitle, stateKey, type RunInfo, type RunNames } from "./tree";
import type { SessionWindow } from "./window";

const ITEMS = ["running", "approval", "risk", "following", "desktop", "lemon"] as const;
type Item = (typeof ITEMS)[number];

interface Entry {
  item: Item;
  text: string;
  command: vscode.Command;
  tooltip?: string;
  warning?: boolean;
}

/** The requests a tooltip names, the oldest first; the rest are counted. */
const NAMED_REQUESTS = 5;
/** The characters of a request a tooltip's line shows. */
const REQUEST_CHARS = 80;

/** What the extension knows beside the window's state; the synthetic states of the shots have none. */
export interface StatusNews {
  /** The numbers and titles of the Runs, by Run ID. */
  runs?: ReadonlyMap<string, RunInfo>;
  /** The signals of the running sessions of the last hour, newest first (./risk.ts). */
  risk?: { signals: readonly Found[]; untold: number; titleOf: (found: Found) => string } | null;
}

/** A request that waits: `what` is the command or the question, null when the row does not say it. */
interface Request {
  host: string;
  session: number;
  kind: "approval" | "question";
  at: number;
  what: string | null;
}

/** The command or the question a waiting row says in its DOING line; null for another request. */
function askedOf({ session: { now } }: SessionRow): string | null {
  const { command, text } = now?.text.args ?? {};
  const what = now?.activity === "question" ? text : (command ?? now?.command);
  return typeof what === "string" ? what : null;
}

/**
 * The open signals of the last hour of the running sessions, newest first: those the extension
 * read from the journals, those of the requests that wait (the host keeps them with the request,
 * not as events), and those the window holds of the session it shows.
 */
function openSignals(
  state: SessionWindowState,
  known: readonly Found[],
  pending: readonly Pending[],
): Found[] {
  const out = [...known];
  const held = new Set(known.map((found) => `${found.host}\n${found.signal.id}`));
  const add = (
    host: string,
    workspace: string,
    session: number,
    signals: readonly RiskSignal[],
  ) => {
    // Desktop writes its times by its own clock; the last hour is one of this computer's.
    const ahead = state.hosts.find(({ id }) => id === host)?.clockOffsetMs ?? 0;
    for (const signal of signals) {
      const key = `${host}\n${signal.id}`;
      const at = signal.at - ahead;
      if (state.now - at > STATUS_WINDOW_MS || held.has(key)) continue;
      held.add(key);
      out.push({ host, workspace, session, episode: null, seq: 0, signal: { ...signal, at } });
    }
  };
  for (const item of pending)
    if (item.kind === "approval")
      add(item.host, item.approval.workspace, item.approval.session, item.approval.risk);
  const { selected } = state;
  if (selected) {
    const { host, session, risk } = selected;
    const row = state.sessions.find((r) => r.host === host && r.session.id === session.id);
    if (isRunning(session, row?.pending)) add(host, session.workspace, session.id, risk);
  }
  return out.sort((a, b) => b.signal.at - a.signal.at || b.seq - a.seq);
}

/**
 * The name of each running session: its title, or `Run #7 · Fix CSV import dates` for a Run, with
 * the agent after it while several agents of the Run run, so that no two lines read the same.
 */
function runningNames(
  rows: readonly SessionRow[],
  l10n: L10n,
  runs: ReadonlyMap<string, RunInfo>,
  numbers: SessionWindowState["runNumbers"],
): string[] {
  return rows.map(({ session }) => {
    const { run } = session;
    const title = sessionTitle(l10n, session.title);
    if (run === null) return title;
    const known = runs.get(run);
    const name = runTitle(
      l10n,
      runNumber(run, known, numbers),
      known ? plainTitle(known.title) : title,
    );
    const agents = rows.filter((other) => other.session.run === run).length;
    return agents > 1 ? `${name} · ${toolName(l10n, session.tool)}` : name;
  });
}

export function statusEntries(
  state: SessionWindowState,
  reachable: boolean,
  l10n: L10n,
  /** The requests of every host, as `Approvals` reads them; without them, those of the rows. */
  requests?: readonly Pending[],
  news: StatusNews = {},
): Entry[] {
  const t = l10n.t.bind(l10n);
  const open = (options?: object): vscode.Command => ({
    title: t("common.windowTitle"),
    command: "lemon.openSessionWindow",
    arguments: options ? [options] : [],
  });
  // What runs, by the one rule of every count (shared/running.ts): a session that waits for the
  // person runs; an idle, paused, failed or ended one does not, though the list still holds it
  // under its Running group for a while (N4-P2-7, section 19.1).
  const running = state.sessions.filter(
    (row) =>
      row.group === "running" && isRunning(row.session, row.pending + (row.runWaits ? 1 : 0)),
  );
  const first = running[0];
  const tip = t("statusbar.open", { key: keyLabels(process.platform).open });
  const entries: Entry[] = [];
  if (!reachable)
    entries.push({
      item: "running",
      text: `$(warning) ${t("statusbar.hostDown")}`,
      tooltip: t("statusbar.hostDownTooltip"),
      command: open({ restart: true }),
    });
  else if (first) {
    const names = runningNames(running, l10n, news.runs ?? new Map(), state.runNumbers);
    const tooltip = running
      .map((row, index) => `${names[index]} · ${t(`tree.${stateKey(row, state.selected)}`)}`)
      .concat(tip)
      .join("\n");
    entries.push({
      item: "running",
      text: `$(sync~spin) ${t("statusbar.running", { count: running.length })}`,
      tooltip,
      command: open({ selection: { host: first.host, session: first.session.id } }),
    });
  } else {
    // Nothing runs, first run included: LEMON's own item, in the slot of `4 running`, opens the
    // window (`start-first-run-*.png`).
    entries.push({
      item: "lemon",
      text: `$(circle-slash) ${t("statusbar.lemon")}`,
      tooltip: tip,
      command: open(),
    });
  }
  const pending: Request[] = (requests ?? []).map((item) => ({
    host: item.host,
    session: sessionOf(item),
    kind: item.kind,
    at: since(item),
    what: itemLabel(item),
  }));
  // The rows say it too, desktop's as well: a request is counted once.
  for (const row of requests ? [] : state.sessions) {
    const selected = state.selected;
    if (selected?.host === row.host && selected.session.id === row.session.id) {
      for (const approval of selected.approvals)
        if (approval.state === "pending")
          pending.push({
            host: row.host,
            session: row.session.id,
            kind: "approval",
            at: approval.requested,
            what: itemLabel({
              kind: "approval",
              host: row.host,
              approval,
              title: l10n.coded(approval.title),
            }),
          });
      for (const question of selected.questions)
        if (question.state === "pending")
          pending.push({
            host: row.host,
            session: row.session.id,
            kind: "question",
            at: row.session.now?.since ?? row.session.updated,
            what: question.question,
          });
    } else if (
      row.pending > 0 &&
      (row.session.now?.activity === "approval" || row.session.now?.activity === "question")
    ) {
      pending.push({
        host: row.host,
        session: row.session.id,
        kind: row.session.now.activity,
        at: row.session.now.since,
        what: row.session.now.command ?? askedOf(row),
      });
    }
  }
  const request = pending.sort((a, b) => a.at - b.at)[0];
  const approvals = pending.filter((p) => p.kind === "approval").length;
  const questions = pending.filter((p) => p.kind === "question").length;
  if (request)
    entries.push({
      item: "approval",
      text: requestText(l10n, approvals, questions),
      tooltip: [
        ...pending.slice(0, NAMED_REQUESTS).map((item) => {
          const waits = t(item.kind === "approval" ? "tree.waiting" : "tree.question");
          const what = item.what === null ? "" : clip(item.what, REQUEST_CHARS);
          if (what === "") return waits;
          return t(item.host === LOCAL ? "statusbar.request" : "statusbar.requestAway", {
            state: waits,
            what,
          });
        }),
        ...(pending.length > NAMED_REQUESTS
          ? [t("statusbar.requestsMore", { count: pending.length - NAMED_REQUESTS })]
          : []),
        t("statusbar.requestsTooltip"),
      ].join("\n"),
      warning: true,
      command: open({
        selection: { host: request.host, session: request.session },
        focus: "approval",
      }),
    });
  const selected = state.selected;
  // Every open signal of the last hour, newest first: the item names each kind among them in the
  // order of section 16.1, as the notification and the RISK list do.
  const signals = openSignals(state, news.risk?.signals ?? [], requests ?? []);
  if (signals.length > 0) {
    const rows = selected ? [...state.sessions, selected] : state.sessions;
    const titleOf = (found: Found) => {
      if (news.risk) return news.risk.titleOf(found);
      const row = rows.find((r) => r.host === found.host && r.session.id === found.session);
      return sessionName(l10n, row?.session);
    };
    const untold = news.risk?.untold ?? 0;
    entries.push({
      item: "risk",
      text: statusText(
        l10n,
        signals.map((found) => found.signal),
        untold,
      ),
      tooltip: [...statusLines(l10n, signals, titleOf, untold), tip].join("\n"),
      command: open(signalLink(signals[0]!, requests ?? [])),
    });
  }
  if (selected) {
    if (selected.follow && selected.session.state !== "ended")
      entries.push({
        item: "following",
        text: `$(eye) ${t("statusbar.following", { tool: toolName(l10n, selected.session.tool) })}`,
        tooltip: `${sessionTitle(l10n, selected.session.title)}\n${t("statusbar.followTooltip")}`,
        command: { title: t("statusbar.followTitle"), command: "lemon.toggleFollow" },
      });
  }
  const desktop = state.hosts.find((item) => item.id !== "local");
  if (desktop) {
    const row = state.sessions.find((item) => item.host === desktop.id);
    entries.push({
      item: "desktop",
      text: `$(device-desktop) ${t("statusbar.desktop", { state: t(`statusbar.${desktop.state}`) })}`,
      warning: desktop.state === "lost",
      tooltip: `${t("statusbar.desktop", { state: t(`statusbar.${desktop.state}`) })}\n${tip}`,
      command: open(row ? { selection: { host: row.host, session: row.session.id } } : undefined),
    });
  }
  return entries;
}

let active: StatusBar | null = null;

/** The status bar of this window, for the end-to-end tests. */
export function activeStatusBar(): StatusBar | null {
  return active;
}

export class StatusBar implements vscode.Disposable {
  private readonly items = new Map<Item, vscode.StatusBarItem>();
  private readonly subscriptions: vscode.Disposable[];
  private readonly runs: RunNames;

  constructor(
    private readonly service: LemonService,
    private readonly window: SessionWindow,
    private readonly l10n: L10n,
    private readonly approvals: Approvals | null,
  ) {
    this.runs = runNamesOf(service);
    for (const [index, key] of ITEMS.entries())
      this.items.set(
        key,
        vscode.window.createStatusBarItem(
          `lemon.${key}`,
          vscode.StatusBarAlignment.Left,
          // The LEMON item shows only when `running` does not, so it takes its place.
          key === "lemon" ? 100 : 100 - index,
        ),
      );
    const language = l10n.onDidChange(() => this.update());
    this.subscriptions = [
      new vscode.Disposable(() => language.dispose()),
      service.onDidChange(() => this.update()),
      window.onDidChange(() => this.update()),
      this.runs.onDidChange(() => this.update()),
      ...(approvals ? [approvals.onDidChange(() => this.update())] : []),
    ];
    const risk = onDidChangeRisk(() => this.update());
    this.subscriptions.push(new vscode.Disposable(() => risk.dispose()));
    active = this;
    this.update();
  }

  /** The item of one place, for the tests; the risk item is this one, ./risk.ts draws none. */
  item(key: Item): vscode.StatusBarItem {
    return this.items.get(key)!;
  }

  /** What the extension knows beside the window's state; nothing while the shots play a state. */
  private news(): StatusNews {
    if (this.window.capturing) return {};
    this.runs.learn(this.window.state.sessions);
    const risk = activeRisk();
    const news = risk?.news();
    return {
      runs: this.runs.known,
      risk:
        risk && news
          ? {
              signals: news.status.signals,
              untold: news.untold,
              titleOf: (found) => risk.titleOf(found),
            }
          : null,
    };
  }

  update(): void {
    const columns = statusEntries(
      this.window.state,
      this.service.status !== "unreachable" && this.service.status !== "unsupported",
      this.l10n,
      this.window.capturing ? undefined : this.approvals?.pending,
      this.news(),
    );
    for (const [key, item] of this.items) {
      const entry = columns.find((column) => column.item === key);
      if (!entry) {
        item.hide();
        continue;
      }
      item.name = this.l10n.t(`statusbar.${key === "following" ? "follow" : key}Title`);
      item.text = entry.text;
      item.tooltip = entry.tooltip;
      item.backgroundColor = entry.warning
        ? new vscode.ThemeColor("statusBarItem.warningBackground")
        : undefined;
      item.command = entry.command;
      item.show();
    }
  }

  dispose(): void {
    if (active === this) active = null;
    for (const subscription of this.subscriptions) subscription.dispose();
    for (const item of this.items.values()) item.dispose();
  }
}
