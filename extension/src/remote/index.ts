// Remote (docs/extension.md section 15): pairing with desktop from VS Code (15.1), the remote
// connection kept while `<root>/hosts/` holds a profile labeled `desktop` (15.2), and what the
// session window shows of desktop: its link state, workspaces and sessions (15.4), with the events
// missed during a drop (15.5). The window reads it through `activeRemote()`.
import { existsSync } from "node:fs";
import * as vscode from "vscode";
import { hostCommand } from "../client";
import type { Lemon } from "../extension";
import { keepWords } from "../format";
import type { L10n } from "../l10n";
import { globalState, kept } from "../memento";
import { notify } from "../notify";
import { installedBinary, isHostScript } from "../paths";
import { inWords } from "../refusal";
import { startServe } from "../serve";
import type { JournalEvent, Session, Tool, Workspace } from "../shared/journal";
import type { HostView, SessionRow, SessionWindowState } from "../shared/messages";
import type { ApprovalDecision } from "../shared/session";
import { RECENT_MS, listedSession, pendingOf } from "../window/journal";
import { RemoteError, RemoteLink, type UncertainStore, type UncertainWrite } from "./link";
import {
  CODE_PATTERN,
  DESKTOP,
  LAPTOP,
  PairError,
  desktopProfile,
  hostRunner,
  pairAdd,
  pairAddresses,
  pairCode,
  pairDesktop,
  pairList,
  pairRemove,
  type HostProfile,
} from "./pair";
import { RemoteWatch, type Progress, type ProgressStore } from "./watch";

export const REMOTE_COMMANDS = [
  "lemon.pairDesktop",
  "lemon.acceptLaptop",
  "lemon.unpairDesktop",
  "lemon.removeLaptop",
  "lemon.retryLink",
] as const;

/** The ID of desktop in the window's state and messages (`HostView.id`, `SessionRow.host`). */
export const REMOTE_HOST = DESKTOP;
/** How often `<root>/hosts/` is looked at for a profile paired outside the extension. */
const SCAN_MS = 5000;
/** How long the answer to a replayed write stays in the `CONNECTION` region. */
const RECONCILED_MS = 60_000;

/** The calls the window makes on desktop: the signature of `HostClient.call`. */
export interface RemoteCaller {
  call(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}

/** Events of desktop as its watch loop applied them: one page, in order, duplicates dropped. */
export interface RemoteNews {
  /** The ID of desktop in the window's state (`REMOTE_HOST`). */
  host: string;
  /** The name of its profile, for the person to read. */
  name: string;
  workspace: string;
  /** How far desktop's clock is ahead of this computer's; null until it was measured. */
  clockOffsetMs: number | null;
  events: readonly JournalEvent[];
}

type Uncertain = NonNullable<NonNullable<SessionWindowState["selected"]>["uncertain"]>;

const TOOL_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
};

/**
 * Desktop as the window sees it: one link, its watch loop, and the views, workspaces and session
 * rows built from them. Desktop's records say `local` for their own host; here they say `desktop`.
 */
export class RemoteHost {
  readonly id = REMOTE_HOST;
  readonly link: RemoteLink;
  readonly watch: RemoteWatch;
  private readonly offs: (() => void)[] = [];

  constructor(
    readonly profile: HostProfile,
    options: {
      binary: string;
      root: string;
      context: vscode.ExtensionContext;
      log: (line: string) => void;
      changed: () => void;
      events?: (news: RemoteNews) => void;
    },
  ) {
    const { binary, root, context, log } = options;
    const uncertain: UncertainStore = kept<UncertainWrite>(
      context,
      `lemon.remote.uncertain.${profile.ref}`,
    );
    const progress: ProgressStore = kept<Progress>(context, `lemon.remote.progress.${profile.ref}`);
    this.link = new RemoteLink({
      binary,
      root,
      host: DESKTOP,
      peerKey: profile.peerKey,
      store: uncertain,
      log,
      startServe: () => startServe(hostCommand(binary, ["serve", "--root", root])),
    });
    this.watch = new RemoteWatch({
      link: this.link,
      store: progress,
      log,
      onEvents: (workspace, events) =>
        options.events?.({
          host: this.id,
          name: profile.name,
          workspace,
          clockOffsetMs: this.link.clockOffsetMs,
          events,
        }),
    });
    this.offs.push(this.link.onChange(options.changed), this.watch.onChange(options.changed));
  }

  get fingerprint(): string {
    return this.link.fingerprint;
  }

  start(): void {
    this.watch.start();
    this.link.start();
  }

  dispose(): void {
    for (const off of this.offs.splice(0)) off();
    this.watch.stop();
    this.link.dispose();
  }

  /** `HostView` of desktop: the `DESKTOP` heading, the banner and the `CONNECTION` region. */
  view(now: number): HostView {
    const { link, watch } = this;
    const model = link.model;
    const reconciled = link.reconciled;
    return {
      id: this.id,
      label: inWords("tree.desktop", "desktop"),
      fingerprint: link.fingerprint,
      state: model.state === "removed" ? "idle" : model.state,
      rttMs: model.state === "connected" ? link.rttMs : null,
      lostAt: model.state === "connected" ? null : model.lostAt,
      retryInMs: model.retryAt === null ? null : Math.max(0, model.retryAt - now),
      attempt: model.state === "connected" || model.failures === 0 ? null : model.failures,
      events: { received: watch.received, waiting: watch.waiting, last: watch.lastEventAt },
      clockOffsetMs: link.clockOffsetMs,
      back: watch.back,
      reconciled:
        reconciled && now - reconciled.at < RECONCILED_MS
          ? {
              method: reconciled.method,
              outcome: reconciled.outcome,
              reason: reconciled.reason,
              at: reconciled.at,
            }
          : null,
    };
  }

  workspaces(): { host: string; workspace: Workspace }[] {
    return [...this.watch.workspaces.values()].map((workspace) => ({ host: this.id, workspace }));
  }

  workspace(id: string): Workspace | undefined {
    return this.watch.workspaces.get(id);
  }

  /**
   * Desktop's sessions as rows of the session list, running first (section 6.2): its agent
   * sessions, and a session of no agent while a request of it waits (`listedSession`, N5-P1-2).
   */
  rows(now: number): SessionRow[] {
    // Desktop's times are on desktop's clock.
    const there = now + (this.link.clockOffsetMs ?? 0);
    const rows: SessionRow[] = [];
    for (const sessions of this.watch.sessions.values()) {
      for (const record of sessions.values()) {
        if (!listedSession(record)) continue;
        const session = this.local(record);
        rows.push({
          host: this.id,
          session,
          pending: pendingOf(session),
          group:
            session.state !== "ended" || there - (session.ended ?? session.updated) < RECENT_MS
              ? "running"
              : "recent",
        });
      }
    }
    const rank = (row: SessionRow) =>
      row.group === "recent" ? 2 : row.session.state === "ended" ? 1 : 0;
    return rows.sort(
      (a, b) =>
        rank(a) - rank(b) || b.session.updated - a.session.updated || b.session.id - a.session.id,
    );
  }

  /** A record of desktop with this window's name for its host. */
  local<T extends { host: string }>(record: T): T {
    return { ...record, host: this.id };
  }

  client(): RemoteCaller {
    return this.link;
  }

  /** The write sent as the link dropped, for the approval card and the `CONNECTION` region. */
  uncertain(): Uncertain | null {
    const write = this.link.uncertain;
    if (!write) return null;
    const { approval, decision } = write.params;
    return {
      method: write.method,
      sentAt: write.sentAt,
      ...(typeof approval === "string" ? { approval } : {}),
      ...(typeof decision === "string" ? { decision: decision as ApprovalDecision } : {}),
    };
  }

  /** A session of desktop this window made: listed before its first event comes. */
  learn(session: Session): void {
    this.watch.learn(session);
  }

  /** A write went through: read desktop's new events without waiting for the next wait. */
  kick(): void {
    this.watch.kick();
  }
}

let active: RemoteHost | null = null;
/** A pairing command is changing `<root>/hosts/`: the scan waits for it. */
let busy = false;
let scanned = 0;
const listeners = new Set<() => void>();

/** Desktop, while a profile labeled `desktop` is paired. */
export function activeRemote(): RemoteHost | null {
  return active;
}

/** Runs on every change of desktop's link, workspaces, sessions or events. */
export function onDidChangeRemote(listener: () => void): { dispose(): void } {
  listeners.add(listener);
  return { dispose: () => listeners.delete(listener) };
}

function changed(): void {
  for (const listener of listeners) listener();
}

const newsListeners = new Set<(news: RemoteNews) => void>();

/** Runs on every page of events that arrived from desktop, once its sessions are up to date. */
export function onRemoteEvents(listener: (news: RemoteNews) => void): { dispose(): void } {
  newsListeners.add(listener);
  return { dispose: () => newsListeners.delete(listener) };
}

function told(news: RemoteNews): void {
  for (const listener of newsListeners) listener(news);
}

/** Whether a failed remote call was the link dropping: the window shows that, not an error. */
export function isAway(error: unknown): boolean {
  return error instanceof RemoteError && !error.answered && error.kind === "away";
}

/** The root and the host program, as the service resolved them (section 2.1). */
function resolveHost(lemon: Lemon): { root: string; binary: string } | null {
  const root = lemon.service.root || lemon.service.currentRoot();
  const hostPath = (
    vscode.workspace.getConfiguration("lemon").get<string>("hostPath", "") ?? ""
  ).trim();
  if (hostPath && isHostScript(hostPath)) return { root, binary: hostPath };
  const installed = installedBinary(root, process.platform);
  if (existsSync(installed)) return { root, binary: installed };
  if (hostPath && existsSync(hostPath)) return { root, binary: hostPath };
  return null;
}

/** Keeps `active` in step with `<root>/hosts/`: a new profile starts a link, a removed one ends it. */
function scan(lemon: Lemon): void {
  if (busy) return;
  scanned = Date.now();
  const host = resolveHost(lemon);
  const profile = host ? desktopProfile(host.root) : null;
  if (active && (!profile || profile.peerKey !== active.profile.peerKey)) {
    active.dispose();
    active = null;
    changed();
  }
  if (!profile || active || !host) return;
  active = new RemoteHost(profile, {
    binary: host.binary,
    root: host.root,
    context: lemon.context,
    log: (line) => lemon.log.line(line),
    changed,
    events: told,
  });
  active.start();
  changed();
}

/**
 * Decision 004: the first Start on desktop asks once, naming desktop's fingerprint:
 * `Start Claude Code on desktop (3F2A-9C11-77D0-1B4E)?`
 */
async function confirmStart(lemon: Lemon, remote: RemoteHost, tool: Tool): Promise<boolean> {
  const key = `lemon.remote.started.${remote.profile.ref}`;
  if (globalState(lemon.context).get<boolean>(key, false)) return true;
  const start = lemon.l10n.t("remote.confirmStart.action");
  const answer = await notify.warning(
    lemon.l10n.t("remote.confirmStart", {
      tool: TOOL_NAMES[tool] ?? tool,
      fingerprint: remote.fingerprint,
    }),
    { modal: true },
    start,
  );
  if (answer !== start) return false;
  await globalState(lemon.context).update(key, true);
  return true;
}

let lemonRef: Lemon | null = null;

/** Asks before the first Start on desktop (decision 004); true when the person agreed. */
export function confirmDesktopStart(tool: Tool): Promise<boolean> {
  const remote = active;
  if (!lemonRef || !remote) return Promise.resolve(false);
  return confirmStart(lemonRef, remote, tool);
}

/** The desktop reply to a pairing request. Keep the code selectable and copy it with Enter. */
export function showDesktopPairingCode(
  l10n: L10n,
  code: string,
  fingerprint: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const input = vscode.window.createInputBox();
    input.title = l10n.t("remote.accept.codeTitle");
    // What to do and the fingerprint to compare. Enter copies the code, which the copy button and
    // VS Code's own line (`Press 'Enter' to confirm`) say: no sentence of ours says it twice
    // (N5-P2-21). VS Code breaks Korean between any two syllables, so the words are kept whole and
    // the line breaks between them (K4-2).
    input.prompt = keepWords(l10n.t("remote.accept.show", { fingerprint }));
    input.value = code;
    // Keep the recognizable code prefix in view. Copy/Enter always copies the entire code.
    input.valueSelection = [0, 0];
    input.ignoreFocusOut = true;
    const copy = { iconPath: new vscode.ThemeIcon("copy"), tooltip: l10n.t("remote.accept.copy") };
    input.buttons = [copy];
    let copying = false;
    const copyCode = async () => {
      if (copying) return;
      copying = true;
      try {
        await vscode.env.clipboard.writeText(code);
      } catch (error) {
        reject(error);
      } finally {
        input.hide();
      }
    };
    input.onDidTriggerButton(() => void copyCode());
    input.onDidAccept(() => void copyCode());
    input.onDidChangeValue((value) => {
      if (value !== code) input.value = code;
    });
    input.onDidHide(() => {
      input.dispose();
      resolve();
    });
    input.show();
  });
}

export function registerRemote(lemon: Lemon): vscode.Disposable[] {
  lemonRef = lemon;
  const { l10n } = lemon;
  const fail = (error: unknown) => {
    const text = error instanceof Error ? error.message : String(error);
    lemon.log.line(`Remote: ${text}`);
    void notify.error(text);
  };
  const host = (): { root: string; binary: string } | null => {
    const found = resolveHost(lemon);
    if (!found) void notify.error(l10n.t("remote.noHost"));
    return found;
  };
  const askCode = (prompt: string, title: string) =>
    vscode.window.showInputBox({
      title,
      prompt,
      ignoreFocusOut: true,
      validateInput: (value) =>
        CODE_PATTERN.test(value.trim()) ? null : l10n.t("remote.codeInvalid"),
    });

  const pairDesktopCommand = async () => {
    const found = host();
    if (!found) return;
    const run = hostRunner(found.binary);
    try {
      const address = pairAddresses()[0];
      if (!address) {
        void notify.error(l10n.t("remote.pair.noAddress"));
        return;
      }
      const code = await pairCode(run, found.root, address);
      const copy = l10n.t("remote.pair.copy");
      const chosen = await notify.info(
        l10n.t("remote.pair.show"),
        {
          modal: true,
          detail: l10n.t("remote.pair.detail", { code: code.code, fingerprint: code.fingerprint }),
        },
        copy,
      );
      if (chosen !== copy) return;
      await vscode.env.clipboard.writeText(code.code);
      const pasted = await askCode(l10n.t("remote.pair.paste"), l10n.t("remote.pair.title"));
      if (!pasted) return;
      const added = await pairDesktop(run, found.root, pasted);
      // A pairing again replaces the profile: the link restarts with the new key.
      active?.dispose();
      active = null;
      scan(lemon);
      activeRemote()?.link.paired();
      void notify.info(l10n.t("remote.pair.done", { fingerprint: added.fingerprint }));
    } catch (error) {
      fail(error);
    }
  };

  const acceptLaptop = async () => {
    const found = host();
    if (!found) return;
    const run = hostRunner(found.binary);
    try {
      const pasted = await askCode(l10n.t("remote.accept.code"), l10n.t("remote.accept.codeTitle"));
      if (!pasted) return;
      const label = await vscode.window.showInputBox({
        title: l10n.t("remote.accept.codeTitle"),
        prompt: l10n.t("remote.accept.label"),
        value: LAPTOP,
        ignoreFocusOut: true,
        validateInput: (value) =>
          value.trim().length >= 1 && value.trim().length <= 64 && !/[\r\n]/.test(value)
            ? null
            : l10n.t("remote.labelInvalid"),
      });
      if (!label) return;
      const added = await pairAdd(run, found.root, {
        name: label.trim(),
        code: pasted,
        expect: "client",
      });
      if (!added.code) throw new PairError(l10n.t("remote.codeInvalid"));
      await showDesktopPairingCode(l10n, added.code, added.fingerprint);
    } catch (error) {
      fail(error);
    }
  };

  const unpairDesktop = async () => {
    const found = host();
    if (!found) return;
    if (!desktopProfile(found.root)) {
      void notify.info(l10n.t("remote.unpair.none"));
      return;
    }
    const unpair = l10n.t("remote.unpair.action");
    const answer = await notify.warning(l10n.t("remote.unpair.confirm"), { modal: true }, unpair);
    if (answer !== unpair) return;
    busy = true;
    try {
      const remote = active;
      active = null;
      if (remote) {
        // The unpair row: close the child and drop its uncertain write; then `pair remove`.
        remote.link.unpair();
        remote.dispose();
      }
      await pairRemove(hostRunner(found.binary), found.root, DESKTOP);
      void notify.info(l10n.t("remote.unpair.done"));
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
      changed();
    }
  };

  const removeLaptop = async () => {
    const found = host();
    if (!found) return;
    const run = hostRunner(found.binary);
    try {
      const list = await pairList(run, found.root);
      if (list.clients.length === 0) {
        void notify.info(l10n.t("remote.remove.none"));
        return;
      }
      const picked = await vscode.window.showQuickPick(
        list.clients.map((client) => ({
          label: client.label,
          description: l10n.t("remote.remove.item", { fingerprint: client.fingerprint }),
        })),
        { placeHolder: l10n.t("remote.remove.pick") },
      );
      if (!picked) return;
      const removed = await pairRemove(run, found.root, picked.label);
      void notify.info(l10n.t("remote.remove.done", { label: removed.label }));
    } catch (error) {
      fail(error);
    }
  };

  const retryLink = async () => {
    scan(lemon);
    if (active) {
      active.link.retry();
      return;
    }
    const pair = l10n.t("remote.retry.pair");
    const answer = await notify.info(l10n.t("remote.retry.none"), pair);
    if (answer === pair) await vscode.commands.executeCommand("lemon.pairDesktop");
  };

  const timer = setInterval(() => scan(lemon), SCAN_MS);
  timer.unref?.();
  // The root and the host program are known once the service has connected.
  const service = lemon.service.onDidChange(() => {
    if (!active && Date.now() - scanned >= 1000) scan(lemon);
  });
  scan(lemon);
  return [
    vscode.commands.registerCommand("lemon.pairDesktop", pairDesktopCommand),
    vscode.commands.registerCommand("lemon.acceptLaptop", acceptLaptop),
    vscode.commands.registerCommand("lemon.unpairDesktop", unpairDesktop),
    vscode.commands.registerCommand("lemon.removeLaptop", removeLaptop),
    vscode.commands.registerCommand("lemon.retryLink", retryLink),
    service,
    new vscode.Disposable(() => {
      clearInterval(timer);
      active?.dispose();
      active = null;
      lemonRef = null;
      listeners.clear();
      newsListeners.clear();
    }),
  ];
}
