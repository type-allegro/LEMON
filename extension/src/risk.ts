// Risk signals in the editor (docs/extension.md sections 6.7 and 16.3): what the status bar item
// `$(globe) Risk: network` says, and the notification of every signal.
//
// The host stores each signal as a `risk` event of its session (section 16.2) and `journal.since`
// delivers it like any event. This module reads those events from the state of each workspace
// folder, and desktop's from its watch loop (section 15.4), tells the status bar (./statusbar.ts,
// which draws the one item) the signals of the running sessions, and raises one notification per
// signal: `<Tool> #<n>: <text>` with `Open session` (and `Stop` for a danger signal) when the
// session window is not in front of the person. A session raises at most one notification per kind
// in 10 minutes; the other signals of that kind in that time are counted into it (`and 3 more`).
// A message on screen cannot change: what is counted after it was shown stands in the status bar at
// once, and in the message that follows when the person answers it. A signal found in an approval
// request is announced by the approval card and its notification instead (section 8.5), so it is not
// announced here. The pre-tool hook of a call tells of its signal before the agent asks for the call:
// such a signal waits `REQUEST_MS` for the request, which then takes it over, or until the call ran.
import * as vscode from "vscode";
import { activeApprovals, idOf, LOCAL, toolLabel, type Pending } from "./approvals";
import type { Lemon, OpenWindowOptions } from "./extension";
import { agentNumber, sessionName, sessionTitle as sessionTitleOf } from "./format";
import { newChangeId } from "./journal";
import type { L10n } from "./l10n";
import { notify } from "./notify";
import { activeRemote, onDidChangeRemote, onRemoteEvents, type RemoteNews } from "./remote";
import type { Episode, Session } from "./shared/journal";
import { isRunning } from "./shared/running";
import type { RiskSignal } from "./shared/session";
import type { WorkspaceState } from "./state";

/** The status item looks at signals of this age and younger (section 6.7). */
export const STATUS_WINDOW_MS = 60 * 60 * 1000;
/** A session raises one notification per kind in this time (section 16.3). */
export const NOTIFY_WINDOW_MS = 10 * 60 * 1000;
/** A signal older than this arrived late (a start, a reconnect, a sleep) and is not announced. */
export const LIVE_MS = 2 * 60 * 1000;
/** Signals of one burst are counted into one notification: the host delivers them together. */
export const COALESCE_MS = 300;
/** How long the signal of a call that has not run waits for the approval request of that call. */
export const REQUEST_MS = 2000;
/** How often the status item looks at the clock, so a signal leaves it after an hour. */
const TICK_MS = 30 * 1000;
/** How long a notification waits for desktop to say the number of an episode. */
const EPISODE_MS = 2000;
const SEEN_LIMIT = 4000;

/** The codicon of a kind: the one of the chips in the webview (section 16.3). */
export const KIND_ICON: Readonly<Record<RiskSignal["kind"], string>> = {
  network: "globe",
  "outside-write": "warning",
  "mass-delete": "error",
  force: "error",
  secret: "key",
  dependencies: "file",
};

const KINDS = new Set<string>(Object.keys(KIND_ICON));

// ------------------------------------------------------------------------------- the signals

/** A signal with where the host stored it. */
export interface Found {
  /** The host whose journal holds it: `local`, or desktop's ID. */
  host: string;
  workspace: string;
  session: number;
  episode: number | null;
  /** The event's `seq`: orders signals of one workspace. */
  seq: number;
  signal: RiskSignal;
}

/** Where the link of a signal leads: the card of its request while that waits, else its event. */
export function signalLink(
  { host, session, signal }: Found,
  pending: readonly Pending[] = activeApprovals()?.pending ?? [],
): OpenWindowOptions {
  const selection = { host, session };
  const { approval, event } = signal;
  if (approval !== null && pending.some((item) => item.host === host && idOf(item) === approval))
    return { selection, focus: { request: approval } };
  if (event !== null) return { selection, target: { event } };
  return approval === null ? { selection } : { selection, target: { request: approval } };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The signal of a `risk` event, or null for any other event or one that is not well formed. */
export function foundOf(event: unknown, host: string = LOCAL): Found | null {
  if (!isObject(event) || event.kind !== "risk") return null;
  const detail = event.detail;
  if (!isObject(detail) || !isObject(detail.signal)) return null;
  const s = detail.signal;
  if (
    typeof s.id !== "string" ||
    typeof s.kind !== "string" ||
    !KINDS.has(s.kind) ||
    (s.severity !== "warn" && s.severity !== "danger") ||
    !isObject(s.text) ||
    typeof s.text.code !== "string" ||
    typeof s.text.text !== "string" ||
    typeof s.at !== "number"
  ) {
    return null;
  }
  if (typeof event.seq !== "number" || typeof event.session !== "number") return null;
  return {
    host,
    workspace: typeof event.workspace === "string" ? event.workspace : "",
    session: event.session,
    episode: typeof event.episode === "number" ? event.episode : null,
    seq: event.seq,
    signal: s as unknown as RiskSignal,
  };
}

/** The `risk` events among `events` that come after `after`, oldest first. */
export function riskAfter(events: readonly unknown[], after: number): Found[] {
  const out: Found[] = [];
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (isObject(event) && typeof event.seq === "number" && event.seq <= after) break;
    const found = foundOf(event);
    if (found && found.seq > after) out.push(found);
  }
  return out.reverse();
}

/** One signal among those of every host. */
const keyOf = (found: Found) => `${found.host}\n${found.workspace}\n${found.signal.id}`;

/** The newest signal first; the event's `seq` and the ID settle a tie. */
function newer(a: Found, b: Found): number {
  return b.signal.at - a.signal.at || b.seq - a.seq || a.signal.id.localeCompare(b.signal.id);
}

// ------------------------------------------------------------------------------ status bar

/** The kinds in the order of the table of section 16.1. */
export const KIND_ORDER: readonly RiskSignal["kind"][] = [
  "outside-write",
  "mass-delete",
  "network",
  "secret",
  "force",
  "dependencies",
];

/** The kinds of `signals` once each, in the order of section 16.1. */
export function kindsOf(signals: readonly Pick<RiskSignal, "kind">[]): RiskSignal["kind"][] {
  const seen = new Set(signals.map((s) => s.kind));
  return KIND_ORDER.filter((kind) => seen.has(kind));
}

/**
 * The status bar's risk item for these open signals, newest first (section 6.7): `$(globe) Risk:
 * network`, or every kind in the order of section 16.1 — `$(globe) Risk: network, dependencies` —
 * in the words of the approval notification, so that the item, the notification and the RISK list
 * name the same kinds. The icon is the newest signal's. `untold` signals were counted into a
 * notification after it was shown, which cannot say so itself: `Risk: network · and 3 more`.
 */
export function statusText(l10n: L10n, signals: readonly RiskSignal[], untold = 0): string {
  const newest = signals[0];
  if (!newest) return "";
  const kinds = kindsOf(signals)
    .map((kind) => l10n.t(`risk.status.kind.${kind}`))
    .join(", ");
  const text = l10n.t("risk.status.text", { kinds });
  return `$(${KIND_ICON[newest.kind]}) ${
    untold > 0 ? l10n.t("risk.status.textMore", { text, count: untold }) : text
  }`;
}

/** One sentence per kind of `signals` (newest first), the kinds in the order of section 16.1. */
export function statusSentences(l10n: L10n, signals: readonly RiskSignal[]): string {
  return kindsOf(signals)
    .map((kind) => signals.find((s) => s.kind === kind))
    .flatMap((s) => (s ? [l10n.coded(s.text)] : []))
    .join("\n");
}

/** What the status item shows, or null when it is hidden. */
export interface RiskStatus {
  found: Found;
  /** How many signals of running sessions the last hour holds. */
  count: number;
  /** All of them, newest first: the item names every kind among them. */
  signals: Found[];
}

/**
 * The newest danger or warn signal of a running session in the last hour (section 6.7); null when
 * there is none. `isRunning` says whether a session runs.
 */
export function pickStatus(
  all: readonly Found[],
  isRunning: (found: Found) => boolean,
  now: number,
): RiskStatus | null {
  const recent = all
    .filter((f) => now - f.signal.at <= STATUS_WINDOW_MS && isRunning(f))
    .sort(newer);
  const head = recent[0];
  return head ? { found: head, count: recent.length, signals: recent } : null;
}

/**
 * The tooltip's lines for these signals, newest first: each session under its name (`Session: <title>`),
 * the session of the newest signal first, with the sentence of each of its kinds (section 16.1's
 * order); then how many the last hour holds, and how many of them no notification has told yet.
 */
export function statusLines(
  l10n: L10n,
  signals: readonly Found[],
  titleOf: (found: Found) => string,
  untold = 0,
): string[] {
  const sessions = new Map<string, Found[]>();
  for (const found of signals) {
    const key = `${found.host}\n${found.session}`;
    sessions.set(key, [...(sessions.get(key) ?? []), found]);
  }
  const lines = [...sessions.values()].flatMap((of) => [
    l10n.t("risk.status.session", { session: titleOf(of[0]!) }),
    ...statusSentences(
      l10n,
      of.map((f) => f.signal),
    ).split("\n"),
  ]);
  if (signals.length > 1) lines.push(l10n.t("risk.status.hour", { count: signals.length }));
  if (untold > 0) lines.push(l10n.t("risk.status.untold", { count: untold }));
  return lines;
}

// -------------------------------------------------------------------------- notifications

/** One notification to show: the newest signal of the burst and how many more it holds. */
export interface Announcement {
  found: Found;
  more: number;
}

interface Open {
  /** When the first signal of this kind raised its notification, by the signal's own time. */
  since: number;
  /** The signals counted into the notification after the first. */
  more: number;
  /** How many of them the person was told of: the count when the notification was shown. */
  told: number;
  /** The newest signal, which the next notification names. */
  latest: Found;
  announcement: Announcement;
  shown: boolean;
}

/**
 * Decides which signals raise a notification. One per signal, except that a session raises at most
 * one per kind in 10 minutes: the other signals of that kind in that time are counted into it.
 * What was counted after the notification was shown is `untold` until the person answers it
 * (`answered`), the kind raises again, or the session window shows it (`settle`).
 * Pure: it never shows anything; `take` hands back what is due.
 */
export class Announcer {
  private readonly open = new Map<string, Open>();
  private readonly seen = new Set<string>();
  private readonly due: Announcement[] = [];

  /** Offers a signal. Returns "raise" when it starts a notification, "counted" when it is added to one. */
  offer(found: Found): "raise" | "counted" | "seen" {
    const id = keyOf(found);
    if (this.seen.has(id)) return "seen";
    this.seen.add(id);
    if (this.seen.size > SEEN_LIMIT) {
      const first = this.seen.values().next().value;
      if (first !== undefined) this.seen.delete(first);
    }
    const key = `${found.host}\n${found.workspace}\n${found.session}\n${found.signal.kind}`;
    const open = this.open.get(key);
    if (open && Math.abs(found.signal.at - open.since) < NOTIFY_WINDOW_MS) {
      open.more += 1;
      open.announcement.more = open.more;
      if (newer(found, open.latest) < 0) open.latest = found;
      // The newest of the burst names itself while the notification waits to be shown.
      if (!open.shown) open.announcement.found = open.latest;
      return "counted";
    }
    // The next notification of the kind also tells what the one before could not say any more.
    const more = open?.shown ? open.more - open.told : 0;
    const announcement: Announcement = { found, more };
    this.open.set(key, {
      since: found.signal.at,
      more,
      told: 0,
      latest: found,
      announcement,
      shown: false,
    });
    this.due.push(announcement);
    return "raise";
  }

  /** The notifications that are due now, oldest first; each is handed over once. */
  take(): Announcement[] {
    const out = this.due.splice(0);
    for (const open of this.open.values()) {
      if (!out.includes(open.announcement)) continue;
      open.shown = true;
      open.told = open.more;
    }
    return out;
  }

  /** The text of a notification is written now: it tells everything counted so far. */
  telling(announcement: Announcement): void {
    for (const open of this.open.values())
      if (open.announcement === announcement) open.told = open.more;
  }

  /**
   * The person answered or closed a notification: what was counted since it was shown, as the
   * notification that tells it (the newest signal, `and 3 more`), or null when there is nothing new
   * or a later notification of the kind took it over.
   */
  answered(announcement: Announcement): Announcement | null {
    for (const open of this.open.values()) {
      if (open.announcement !== announcement) continue;
      if (open.more <= open.told) return null;
      open.told = open.more;
      open.announcement = { found: open.latest, more: open.more };
      return open.announcement;
    }
    return null;
  }

  /** How many signals were counted into a notification after it was shown, of the sessions `of` keeps. */
  untold(of: (found: Found) => boolean): number {
    let count = 0;
    for (const open of this.open.values())
      if (open.shown && of(open.latest)) count += open.more - open.told;
    return count;
  }

  /** The person sees every signal in the session window: nothing is untold. */
  settle(): void {
    for (const open of this.open.values()) if (open.shown) open.told = open.more;
  }

  /** Forgets the open notifications of a session that ended. */
  forget(workspace: string, session: number, host: string = LOCAL): void {
    const prefix = `${host}\n${workspace}\n${session}\n`;
    for (const key of this.open.keys()) if (key.startsWith(prefix)) this.open.delete(key);
  }
}

/** Desktop's name in the person's language; another host is named as its profile is. */
function hostLabel(l10n: L10n, name: string): string {
  return name.trim().toLowerCase() === "desktop" ? l10n.t("tree.desktop") : name;
}

/**
 * The text of a notification (section 16.3): `<Tool> #<n>: <text>`, `<Tool> on desktop #<n>: <text>`
 * for a session of another host (`host`, its profile's name), and what follows it: the count and
 * the session, by its title or by its agent and `sessionNumber`, its newest episode.
 */
export function notificationText(
  l10n: L10n,
  announcement: Announcement,
  tool: string,
  episodeNumber: number | null,
  sessionTitle: string | undefined,
  host: string | null = null,
  sessionNumber: number | null = null,
): { message: string; detail: string } {
  const { found, more } = announcement;
  const text = l10n.coded(found.signal.text);
  const label = toolLabel(l10n, tool);
  const who =
    host === null ? label : l10n.t("risk.notify.on", { tool: label, host: hostLabel(l10n, host) });
  const message =
    episodeNumber === null
      ? l10n.t("risk.notify.messageNoEpisode", { tool: who, text })
      : l10n.t("risk.notify.message", { tool: who, episode: episodeNumber, text });
  const session =
    sessionTitleOf(l10n, sessionTitle ?? "").trim() || agentNumber(l10n, label, sessionNumber);
  return {
    message,
    detail:
      more > 0
        ? l10n.t("risk.notify.detailMore", { count: more, session })
        : l10n.t("risk.notify.detail", { session }),
  };
}

/** Is the person looking at the session window? Then the RISK region shows it. */
export function windowIsInFront(): boolean {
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

// ------------------------------------------------------------------------- the controller

/** What this module needs of a host connection. */
interface Host {
  call(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What the status bar item shows of the running sessions' signals (section 6.7). */
export interface RiskNews {
  status: RiskStatus;
  /** The signals counted into a notification after it was shown. */
  untold: number;
}

const listeners = new Set<() => void>();

/** Runs when a signal, its session or what the person was told of it changed. */
export function onDidChangeRisk(listener: () => void): { dispose(): void } {
  listeners.add(listener);
  return { dispose: () => listeners.delete(listener) };
}

export class Risk implements vscode.Disposable {
  private readonly announcer = new Announcer();
  private readonly cursor = new Map<string, number>();
  /** Desktop's signals of the last hour, by host and ID, their times on this computer's clock. */
  private readonly remote = new Map<string, Found>();
  /** The name of the profile of each host that sent one. */
  private readonly names = new Map<string, string>();
  private readonly subscriptions: vscode.Disposable[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flush: NodeJS.Timeout | null = null;
  /** Signals of calls that have not run, each with the timer that announces it (`REQUEST_MS`). */
  private readonly held = new Map<string, NodeJS.Timeout>();
  /** Signals an approval request names: its card and its notification announce them. */
  private readonly asked = new Set<string>();
  private disposed = false;

  constructor(
    private readonly lemon: Lemon,
    private readonly now: () => number = Date.now,
  ) {
    const changes = onDidChangeRemote(() => this.remoteChanged());
    const events = onRemoteEvents((news) => this.remoteEvents(news));
    this.subscriptions.push(
      lemon.service.onDidChange(() => this.refresh()),
      new vscode.Disposable(() => changes.dispose()),
      new vscode.Disposable(() => events.dispose()),
    );
    this.timer = setInterval(() => this.changed(), TICK_MS);
    this.refresh();
  }

  private changed(): void {
    for (const listener of listeners) listener();
  }

  private states(): WorkspaceState[] {
    return this.lemon.service.stateList();
  }

  private sessionOf(found: Found): Session | undefined {
    const { host, workspace, session } = found;
    if (host !== LOCAL) {
      const remote = activeRemote();
      return remote?.id === host ? remote.watch.sessions.get(workspace)?.get(session) : undefined;
    }
    for (const state of this.states()) {
      if (workspace !== "" && state.id !== workspace) continue;
      const found = state.sessions.get(session);
      if (found) return found;
    }
    return undefined;
  }

  /** The signals in the events the folders hold and those of desktop, newest first. */
  private all(): Found[] {
    const out: Found[] = [...this.remote.values()];
    for (const state of this.states()) out.push(...riskAfter(state.events, 0));
    return out.sort(newer);
  }

  /** What the status item shows now; null when no running session has a signal of the last hour. */
  news(): RiskNews | null {
    // The RISK region of the session window in front of the person shows them all.
    if (windowIsInFront()) this.announcer.settle();
    const now = this.now();
    const running = (found: Found) => {
      const session = this.sessionOf(found);
      return session !== undefined && isRunning(session);
    };
    const status = pickStatus(this.all(), running, now);
    if (!status) return null;
    const untold = this.announcer.untold(
      (found) => now - found.signal.at <= STATUS_WINDOW_MS && running(found),
    );
    return { status, untold };
  }

  /** The session of a signal as the status item's tooltip names it. */
  titleOf(found: Found): string {
    const { l10n } = this.lemon;
    const title = sessionName(l10n, this.sessionOf(found));
    if (found.host === LOCAL) return title;
    return `${title} · ${hostLabel(l10n, this.names.get(found.host) ?? found.host)}`;
  }

  /** Reads what is new, announces it and tells the status bar. */
  refresh(): void {
    if (this.disposed) return;
    for (const state of this.states()) {
      const key = state.id ?? state.folder.path;
      const after = this.cursor.get(key) ?? 0;
      const fresh = riskAfter(state.events, after);
      const last = state.events[state.events.length - 1];
      if (last && typeof last.seq === "number") this.cursor.set(key, Math.max(after, last.seq));
      for (const found of fresh) this.consider(found);
    }
    this.changed();
  }

  /**
   * Events of desktop as its watch loop applied them. A page that comes again after a reconnect
   * holds signals this module knows: they are neither shown nor announced twice.
   */
  private remoteEvents(news: RemoteNews): void {
    if (this.disposed) return;
    let fresh = false;
    for (const [key, found] of this.remote)
      if (this.now() - found.signal.at > STATUS_WINDOW_MS) this.remote.delete(key);
    for (const event of news.events) {
      const there = foundOf(event, news.host);
      if (!there) continue;
      const key = keyOf(there);
      // Desktop's times are on desktop's clock.
      const at = there.signal.at - (news.clockOffsetMs ?? 0);
      const found: Found = { ...there, signal: { ...there.signal, at } };
      const known = this.remote.get(key);
      if (known) {
        // The same signal once more is news when a request took it over.
        if (known.signal.approval === null && there.signal.approval !== null) {
          this.remote.set(key, found);
          this.consider(found);
        }
        continue;
      }
      if (this.now() - at > STATUS_WINDOW_MS) continue;
      this.remote.set(key, found);
      this.names.set(news.host, news.name);
      this.consider(found);
      fresh = true;
    }
    if (fresh) this.changed();
  }

  /** Desktop's link or sessions changed: its signals go with the pairing, and its states move. */
  private remoteChanged(): void {
    if (this.disposed || this.remote.size === 0) return;
    if (!activeRemote()) this.remote.clear();
    this.changed();
  }

  private consider(found: Found): void {
    const key = keyOf(found);
    // The approval card and its notification announce a signal of an approval request, also when the
    // hook of the call told of it first: one event is one notification.
    if (found.signal.approval !== null) {
      this.asked.add(key);
      clearTimeout(this.held.get(key));
      this.held.delete(key);
      return;
    }
    if (this.asked.has(key)) return;
    if (this.now() - found.signal.at > LIVE_MS) return;
    // A call that ran is not asked for any more.
    if (found.signal.event !== null) {
      clearTimeout(this.held.get(key));
      this.held.delete(key);
      return this.announce(found);
    }
    if (this.held.has(key)) return;
    const timer = setTimeout(() => {
      this.held.delete(key);
      this.announce(found);
    }, REQUEST_MS);
    this.held.set(key, timer);
  }

  /**
   * Offers a signal to the notifications, unless the person sees it or it is history, which an
   * import brings. The end of a session holds nothing back: what the last command of a short one
   * deleted is found after it.
   */
  private announce(found: Found): void {
    if (windowIsInFront()) return;
    const session = this.sessionOf(found);
    if (session?.state === "ended" && session.origin === "import") return;
    if (this.announcer.offer(found) === "raise" && this.flush === null) {
      this.flush = setTimeout(() => {
        this.flush = null;
        this.announceDue();
      }, COALESCE_MS);
    }
  }

  private announceDue(): void {
    if (this.disposed) return;
    for (const announcement of this.announcer.take())
      if (!this.asked.has(keyOf(announcement.found))) void this.show(announcement);
  }

  private episodeNumber(found: Found): number | null {
    if (found.episode === null) return null;
    for (const state of this.states()) {
      if (found.workspace !== "" && state.id !== found.workspace) continue;
      const episode = state.episodes.get(found.episode);
      if (episode) return episode.number;
    }
    return null;
  }

  /** The number of an episode of desktop, which its watch loop does not keep; null without an answer. */
  private async remoteEpisodeNumber(found: Found): Promise<number | null> {
    const remote = activeRemote();
    if (found.episode === null || remote?.id !== found.host) return null;
    try {
      const { episodes } = (await remote
        .client()
        .call(
          "journal.episodes",
          { workspace: found.workspace, session: found.session, limit: 50 },
          EPISODE_MS,
        )) as { episodes: Pick<Episode, "id" | "number">[] };
      return episodes.find((episode) => episode.id === found.episode)?.number ?? null;
    } catch {
      return null;
    }
  }

  /** The `Stop` of a danger notification: interrupt the turn of a session LEMON can reach. */
  private stoppable(session: Session | undefined): boolean {
    return session !== undefined && session.control !== null && session.state === "running";
  }

  private async show(announcement: Announcement): Promise<void> {
    const l10n = this.lemon.l10n;
    const { found } = announcement;
    const away = found.host !== LOCAL;
    const episode = away ? await this.remoteEpisodeNumber(found) : this.episodeNumber(found);
    if (this.disposed) return;
    const session = this.sessionOf(found);
    this.announcer.telling(announcement);
    const { message, detail } = notificationText(
      l10n,
      announcement,
      session?.tool ?? session?.actor ?? "claude-code",
      episode,
      session?.title,
      away ? (this.names.get(found.host) ?? found.host) : null,
      session?.number,
    );
    const open = l10n.t("risk.notify.open");
    const stop = l10n.t("risk.notify.stop");
    const buttons =
      found.signal.severity === "danger" && this.stoppable(session) ? [open, stop] : [open];
    // VS Code draws the `detail` option of modal messages only, so the count and the session are in
    // the message itself, as in the approval's notification.
    const choice = await notify.warning(`${message} · ${detail}`, ...buttons);
    // What was counted while the message was on screen, which could not change.
    const later = this.announcer.answered(announcement);
    this.changed();
    if (choice === open) this.lemon.openWindow(signalLink(found));
    else if (choice === stop) await this.stop(found, session);
    // The window that `Open session` brings to the front shows every signal itself.
    if (later && choice !== open && !this.disposed && !windowIsInFront()) await this.show(later);
  }

  /** `session.interrupt` for a driven session; `session.stop` for one LEMON only watches or is attached to. */
  async stop(found: Found, session: Session | undefined): Promise<void> {
    const remote = found.host === LOCAL ? null : activeRemote();
    const host = (
      found.host === LOCAL ? this.lemon.service.client : (remote?.client() ?? null)
    ) as Host | null;
    if (!host || !session) return;
    const method = session.control === "driven" ? "session.interrupt" : "session.stop";
    try {
      await host.call(method, { session: found.session, change: newChangeId() });
      remote?.kick();
    } catch (error) {
      void notify.warning(
        this.lemon.l10n.t("risk.notify.stopFailed", { reason: errorText(error) }),
      );
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    if (this.flush) clearTimeout(this.flush);
    for (const timer of this.held.values()) clearTimeout(timer);
    this.held.clear();
    for (const s of this.subscriptions) s.dispose();
  }
}

let active: Risk | null = null;

/** The running risk module, for tests and for the session window. */
export function activeRisk(): Risk | null {
  return active;
}

export function registerRisk(lemon: Lemon): vscode.Disposable[] {
  const risk = new Risk(lemon);
  active = risk;
  // The status bar was there first and asks `activeRisk()` for the signals.
  risk.refresh();
  return [
    risk,
    new vscode.Disposable(() => {
      if (active === risk) active = null;
    }),
  ];
}
