// Revert (docs/extension.md sections 13.5–13.7): preview, recheck, pause of a running agent
// (done by the host), apply once with a reused change ID, refusals with side-by-side comparison
// and ways forward; the `Revert #n` tab `lemon.revert` and all revert commands.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import * as vscode from "vscode";
import type { BlameManager } from "./blame";
import { errorMessage, isNonNegInt, parseRevertTarget } from "./changes/validate";
import { HostError } from "./client";
import type { Lemon } from "./extension";
import { ownLabel, sessionName, titleWords, writerName } from "./format";
import { notify } from "./notify";
import {
  hostCall,
  hostTitle,
  isAway,
  onDesktop,
  refusedWhileDown,
  sentAsDropped,
  unknownToHost,
} from "./remote/route";
import { tabIcon } from "./icons";
import { newChangeId } from "./journal";
import { keyLabels } from "./l10n";
import { hostPath, rootOf } from "./paths";
import type { ChangeScope, ChangesMethods, RevertPreview, RevertTarget } from "./shared/changes";
import type { Session } from "./shared/journal";
import { translateCoded } from "./shared/l10n";
import type { RevertSession, RevertState, ToWebview } from "./shared/messages";
import { isRunning, runState } from "./shared/running";
import type { SessionMethods } from "./shared/session";
import { activeRemote } from "./remote";
import { pickRun } from "./runs";
import { focusOnceReady } from "./window/focus";
import { htmlFor, pageOptions } from "./window/page";
import { hostMessage, hostReach, whileDown } from "./window/reach";

export const REVERT_VIEW_TYPE = "lemon.revert";
export const REVERT_DIFF_SCHEME = "lemon-revert";

export const REVERT_COMMANDS = [
  "lemon.revertEdit",
  "lemon.revertFile",
  "lemon.revertEpisode",
  "lemon.revertSession",
  "lemon.revertRun",
  "lemon.applyRevert",
] as const;

export interface RevertOpenRequest {
  host?: string;
  workspace: string;
  target: RevertTarget;
  /** The surface the person opened the revert from, for the tab's subtitle. */
  from?: "changes";
  /** What the Changes tab the revert was opened from shows; Cancel goes back to it. */
  scope?: ChangeScope;
}

export interface RevertDeps {
  blame?: BlameManager;
}

/** `<tree>/<path>`, or the path alone in the main folder: how the host names a file. */
function fileKey(file: { tree: string; path: string }): string {
  return file.tree ? `${file.tree}/${file.path}` : file.path;
}

/**
 * The files of `preview` that an apply wrote and that still exist, as absolute paths under the
 * workspace folder `root`: the documents that may need a reload after the apply. `written` is
 * `revert.apply`'s `files`: each path joined to its tree (`<tree>/<path>`, the path alone in the
 * main tree).
 */
export function revertedPaths(
  root: string,
  preview: Pick<RevertPreview, "files">,
  written: readonly string[],
): string[] {
  const wrote = new Set(written);
  return preview.files
    .filter((f) => wrote.has(fileKey(f)))
    .filter((f) => f.action === "restore" || f.action === "recreate")
    .map((f) => (f.tree ? resolve(root, f.tree, f.path) : resolve(root, f.path)));
}

/** Whether an open document still shows other text than the file on disk (EOL and BOM aside). */
export function showsOtherText(documentText: string, diskText: string): boolean {
  const norm = (s: string) => s.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  return norm(documentText) !== norm(diskText);
}

/** Serves before/after text of a RevertPreview for `Open side by side` (`vscode.diff`). */
class RevertDiffContent implements vscode.TextDocumentContentProvider {
  private readonly store = new Map<string, string>();

  set(key: string, text: string): vscode.Uri {
    if (this.store.size > 60) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, text);
    return vscode.Uri.from({
      scheme: REVERT_DIFF_SCHEME,
      path: `/${encodeURIComponent(key)}`,
    });
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    const key = decodeURIComponent(uri.path.replace(/^\/+/, ""));
    return this.store.get(key) ?? "";
  }
}

/** The changes a target is a part of, as Changes shows them; null for an edit, which names none. */
function scopeOf(target: RevertTarget): ChangeScope | null {
  if ("episode" in target && target.episode !== undefined) return { episode: target.episode };
  if ("session" in target && target.session !== undefined) return { session: target.session };
  if ("run" in target && target.run !== undefined) return { run: target.run };
  if ("scope" in target && target.scope !== undefined) return target.scope;
  return null;
}

/** The scope of a file target as a part of `targetKey`: two scopes, or two filters, are two tabs. */
function scopeKey(target: Extract<RevertTarget, { kind: "file" | "files" | "hunks" }>): string {
  const { scope, who } = target;
  if (scope) return JSON.stringify([scope, who ?? null]);
  return String(target.episode ?? target.session ?? target.run ?? "");
}

/** A session as the tab names it; a host that knows the number of its newest episode says it. */
function named({ id, actor, title, number }: Session): RevertSession {
  return { session: id, actor, title, ...(typeof number === "number" ? { number } : {}) };
}

/** Whether the host is an older one that does not know the `scope` of `target` (section 13.5). */
function hostIsOlder(error: unknown, target: RevertTarget): boolean {
  return "scope" in target && target.scope !== undefined && unknownToHost(error);
}

function targetKey(target: RevertTarget): string {
  switch (target.kind) {
    case "edit":
      return `edit:${target.event}`;
    case "episode":
      return `episode:${target.episode}`;
    case "session":
      return `session:${target.session}`;
    case "run":
      return `run:${target.run}`;
    case "file":
      return `file:${scopeKey(target)}:${target.tree}/${target.path}`;
    case "hunks":
      return `hunks:${scopeKey(target)}:${target.tree}/${target.path}`;
    case "files":
      return `files:${scopeKey(target)}:${
        "files" in target
          ? target.files.map(fileKey).join(",")
          : `${target.tree}:${target.paths.join(",")}`
      }`;
  }
}

function tabTitle(lemon: Lemon, preview: RevertPreview | null, target: RevertTarget): string {
  const num = preview?.title.args["number"];
  if (target.kind === "run" && typeof num === "number") {
    return lemon.l10n.t("changes.revert.tabTitleRun", { number: num });
  }
  if (typeof num === "number") {
    return lemon.l10n.t("changes.revert.tabTitle", { number: num });
  }
  return lemon.l10n.t("changes.revert.tabTitleGeneric");
}

export class RevertPanels implements vscode.Disposable {
  private readonly panels = new Map<string, RevertEntry>();
  private readonly subscriptions: vscode.Disposable[] = [];
  readonly diffContent = new RevertDiffContent();
  private activeKey: string | null = null;

  constructor(private readonly lemon: Lemon) {
    const l10nSub = lemon.l10n.onDidChange(() => {
      for (const entry of this.panels.values()) entry.onLanguageChange();
    });
    this.subscriptions.push(
      new vscode.Disposable(() => l10nSub.dispose()),
      hostReach(lemon).onDidChange(() => {
        for (const entry of this.panels.values()) entry.hostChanged();
      }),
    );
  }

  async open(req: RevertOpenRequest): Promise<void> {
    const host = req.host ?? "local";
    const key = `${host}:${req.workspace}:${targetKey(req.target)}`;
    const existing = this.panels.get(key);
    if (existing) {
      existing.scope = req.scope ?? existing.scope;
      existing.panel.reveal(undefined, false);
      await existing.loadPreview(req.target);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      REVERT_VIEW_TYPE,
      hostTitle(this.lemon, host, tabTitle(this.lemon, null, req.target)),
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      { ...pageOptions(this.lemon.context.extensionUri), retainContextWhenHidden: true },
    );
    focusOnceReady(panel);
    this.adopt(panel, host, req.workspace, req.target, req.from, req.scope);
  }

  adopt(
    panel: vscode.WebviewPanel,
    host: string,
    workspace: string,
    target: RevertTarget,
    from?: "changes",
    scope?: ChangeScope,
  ): void {
    panel.title = hostTitle(this.lemon, host, tabTitle(this.lemon, null, target));
    const key = `${host}:${workspace}:${targetKey(target)}`;
    const entry = new RevertEntry(
      this.lemon,
      panel,
      host,
      workspace,
      target,
      this.diffContent,
      from,
      scope,
      () => {
        this.panels.delete(key);
        if (this.activeKey === key) this.activeKey = null;
      },
    );
    this.panels.set(key, entry);
    this.activeKey = key;
    panel.onDidChangeViewState(() => {
      if (panel.active) this.activeKey = key;
    });
    void entry.loadPreview(target);
  }

  serializer(): vscode.WebviewPanelSerializer {
    return {
      deserializeWebviewPanel: async (panel, state) => {
        const s =
          typeof state === "object" && state !== null ? (state as Record<string, unknown>) : null;
        const workspace = typeof s?.workspace === "string" ? s.workspace : "";
        const target = parseRevertTarget(s?.target);
        if (!workspace || !target) {
          panel.dispose();
          return;
        }
        this.adopt(panel, typeof s?.host === "string" ? s.host : "local", workspace, target);
      },
    };
  }

  /** Sends `{ type: "key", command: "revert" }` to the active Revert tab (`ctrl+enter`). */
  async applyActive(): Promise<void> {
    const entry = this.activeEntry();
    if (!entry) return;
    await entry.sendKey("revert");
  }

  activeEntry(): RevertEntry | undefined {
    return (
      (this.activeKey ? this.panels.get(this.activeKey) : undefined) ?? [...this.panels.values()][0]
    );
  }

  lastState(): RevertState | null {
    return this.activeEntry()?.lastState ?? null;
  }

  lastError(): string | null {
    return this.activeEntry()?.lastError ?? null;
  }

  async receive(message: unknown): Promise<void> {
    const entry = this.activeEntry();
    if (entry) await entry.receive(message);
  }

  dispose(): void {
    for (const entry of [...this.panels.values()]) entry.dispose();
    this.panels.clear();
    for (const s of this.subscriptions) s.dispose();
  }
}

class RevertEntry implements vscode.Disposable {
  private rev = 0;
  private ready = false;
  private disposed = false;
  /** One client change ID per (preview.id + digest), reused on repeated Apply presses. */
  private readonly changeIds = new Map<string, string>();
  /**
   * An apply this computer's host did not answer. It may have written files and finish the rest at
   * its next start (section 13.5, crash recovery), so the same change is sent again once it is back:
   * the host answers with the result it stored, or that it knows of no such preview.
   */
  private unanswered: { preview: string; digest: string; retire: number[] } | null = null;
  /** The sessions the host pauses when the shown preview is applied. */
  private asked: number[] = [];
  /** Those an apply paused that were paused when last asked: they stay so until continued. */
  private paused: RevertSession[] = [];
  /** The sessions whose `Continue` is on its way. */
  private readonly continuing = new Set<number>();
  target: RevertTarget;
  lastState: RevertState | null = null;
  lastError: string | null = null;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(
    private readonly lemon: Lemon,
    readonly panel: vscode.WebviewPanel,
    readonly host: string,
    readonly workspace: string,
    initialTarget: RevertTarget,
    private readonly diffContent: RevertDiffContent,
    private readonly from: "changes" | undefined,
    /** What the Changes tab that opened the revert shows. */
    public scope: ChangeScope | undefined,
    onDispose: () => void,
  ) {
    this.target = initialTarget;
    const uri = lemon.context.extensionUri;
    panel.iconPath = tabIcon(uri);
    panel.webview.options = pageOptions(uri);
    panel.webview.html = htmlFor(panel.webview, uri, "revert", lemon.l10n.language);
    this.subscriptions.push(
      panel.webview.onDidReceiveMessage((m) => void this.receive(m)),
      panel.onDidDispose(() => {
        this.disposed = true;
        onDispose();
        for (const s of this.subscriptions) s.dispose();
      }),
    );
  }

  onLanguageChange(): void {
    if (this.disposed) return;
    this.panel.title = hostTitle(
      this.lemon,
      this.host,
      tabTitle(this.lemon, this.lastState?.preview ?? null, this.target),
    );
    if (this.ready) void this.post(this.initMessage());
  }

  private initMessage(): ToWebview {
    return {
      type: "init",
      language: this.lemon.l10n.language,
      catalog: this.lemon.l10n.catalog(),
      keys: keyLabels(process.platform),
    };
  }

  private async post(message: ToWebview): Promise<void> {
    if (this.disposed) return;
    await this.panel.webview.postMessage(message);
  }

  async sendKey(command: "revert"): Promise<void> {
    await this.post({ type: "key", command });
  }

  /** Returns the stable change ID for a preview + digest so pressing Revert twice applies once. */
  changeIdFor(previewId: string, digest: string): string {
    const key = `${previewId}:${digest}`;
    const existing = this.changeIds.get(key);
    if (existing) return existing;
    const fresh = newChangeId();
    this.changeIds.set(key, fresh);
    return fresh;
  }

  /**
   * This computer's host stopped or started answering (section 6.10): while it does not, the
   * preview stays under the host notice with Revert off; once it does, the preview is checked again
   * against the files as they are. An applied revert stays as it is.
   */
  hostChanged(): void {
    if (this.disposed || this.host !== "local" || this.lastState?.stage === "applying") return;
    const open = this.unanswered;
    if (open && this.lemon.service.status === "connected") {
      void this.apply(open.preview, open.digest, open.retire);
      return;
    }
    if (this.lastState?.stage !== "applied") {
      void this.loadPreview(this.target);
      return;
    }
    if (this.ready) {
      void this.postDown().then((posted) => {
        if (!posted && this.lastState) {
          void this.post({ type: "state", rev: ++this.rev, state: this.lastState });
        }
      });
    }
  }

  /** While this computer's host does not answer: posts the kept preview, or the notice alone. */
  private async postDown(): Promise<boolean> {
    const down = whileDown(this.lemon, this.host, this.lastState);
    if (!down) return false;
    const message: ToWebview =
      "state" in down ? { type: "state", rev: ++this.rev, state: down.state } : down.message;
    if (this.ready) await this.post(message);
    return true;
  }

  /** The label of the external tool whose session or episode `target` is of (section 3.1). */
  private ownTool(target: RevertTarget): { ownTool?: string } {
    const sessions = onDesktop(this.host)
      ? (activeRemote()?.watch?.sessions.get(this.workspace) ?? new Map())
      : (this.lemon.service.stateByWorkspace(this.workspace)?.sessions ?? new Map());
    const of = "session" in target ? target.session : undefined;
    const episode = "episode" in target ? target.episode : undefined;
    const session: Session | undefined =
      of !== undefined
        ? sessions.get(of)
        : [...sessions.values()].find(
            (s) => episode !== undefined && s.episodes?.includes(episode),
          );
    const label = session ? ownLabel(session.actor, session.tool) : null;
    return label === null ? {} : { ownTool: label };
  }

  async loadPreview(target: RevertTarget, preserveError = false): Promise<void> {
    // Another target, or a new preview of this one: the open apply is over.
    if (target !== this.target) this.unanswered = null;
    this.target = target;
    if (!preserveError) this.lastError = null;
    if (await this.postDown()) return;
    try {
      // Thousands of files are read and compared once more, on a slow disk too.
      const preview = await hostCall<RevertPreview>(
        this.lemon,
        this.host,
        "revert.preview",
        { workspace: this.workspace, target },
        75_000,
      );
      if (this.disposed) return;
      this.panel.title = hostTitle(this.lemon, this.host, tabTitle(this.lemon, preview, target));
      const now = Date.now();
      const firstRefused = preview.files.find((f) => f.action === "refused");
      const { pause } = preview;
      this.asked = pause ? (pause.sessions ?? [pause.session]) : [];
      const known = this.sessionsKnown(this.asked, now);
      // The page says a session is still working here, and that LEMON pauses it, only while it
      // runs by the rule of every count (shared/running.ts): not once it is idle, paused, done,
      // failed or ended, whatever the host's journal state still says (N4-P2-37).
      const running = this.asked.filter((id) => {
        const session = known.get(id);
        return !session || isRunning(session);
      });
      const [first] = running;
      const shown =
        running.length === this.asked.length
          ? preview
          : {
              ...preview,
              pause: first === undefined ? null : { session: first, sessions: running },
            };
      const pausing = running.flatMap((id) => {
        const session = known.get(id);
        return session ? [named(session)] : [];
      });
      // One continued elsewhere meanwhile is not offered again.
      if (this.paused.length > 0) {
        this.paused = await this.pausedOf(this.paused.map((s) => s.session));
        if (this.disposed) return;
      }
      const state: RevertState = {
        now,
        host: this.host,
        workspace: this.workspace,
        preview: shown,
        ...(pausing.length > 0 ? { pauseSessions: pausing } : {}),
        ...(this.paused.length > 0 ? { paused: this.paused } : {}),
        ...this.ownTool(target),
        stage: preview.ok ? "rechecked" : "refused",
        recheckedAt: now,
        result: null,
        selected: firstRefused
          ? fileKey(firstRefused)
          : preview.files[0]
            ? fileKey(preview.files[0])
            : null,
        ...(this.from ? { from: this.from } : {}),
      };
      this.lastState = state;
      if (this.ready) {
        await this.post({ type: "state", rev: ++this.rev, state });
      }
    } catch (error) {
      const msg = errorMessage(error);
      this.lastError = msg;
      this.lemon.log.line(`revert.preview failed: ${msg}`);
      if (this.ready) {
        const older = onDesktop(this.host)
          ? "changes.revert.olderDesktop"
          : "changes.revert.olderHost";
        const code = hostIsOlder(error, target) ? older : "changes.revert.previewFailed";
        const args = { message: msg };
        await this.post({
          type: "unavailable",
          reason: { code, args, text: this.lemon.l10n.t(code, args) },
        });
      }
    }
  }

  /** The records of `ids` the window holds of the tab's host. */
  private sessionsKnown(ids: readonly number[], now: number): Map<number, Session> {
    const known = new Map<number, Session>();
    if (ids.length === 0) return known;
    if (onDesktop(this.host)) {
      for (const { session } of activeRemote()?.rows(now) ?? [])
        if (session.workspace === this.workspace && ids.includes(session.id))
          known.set(session.id, session);
      return known;
    }
    const sessions = this.lemon.service.stateByWorkspace(this.workspace)?.sessions;
    for (const id of ids) {
      const session = sessions?.get(id);
      if (session) known.set(id, session);
    }
    return known;
  }

  /**
   * Those of `ids` that are paused now, asked of the host: what the window holds can be older than
   * the apply that paused them. One the host says nothing of is left out.
   */
  private async pausedOf(ids: readonly number[]): Promise<RevertSession[]> {
    const shown = await Promise.all(
      ids.map(async (id) => {
        try {
          const { session } = await hostCall<SessionMethods["session.show"]["result"]>(
            this.lemon,
            this.host,
            "session.show",
            { session: id },
          );
          return runState(session) === "paused" ? [named(session)] : [];
        } catch (error) {
          this.lemon.log.line(`session.show ${id} failed: ${errorMessage(error)}`);
          return [];
        }
      }),
    );
    return shown.flat();
  }

  /** After an apply, whatever became of it: the sessions it paused stay so (section 13.5). */
  private async notePaused(): Promise<void> {
    const ids = new Set([...this.paused.map((s) => s.session), ...this.asked]);
    this.paused = ids.size > 0 ? await this.pausedOf([...ids]) : [];
  }

  /** `Continue` of a session an apply of this tab paused. */
  async continueSession(session: number): Promise<void> {
    if (!this.paused.some((s) => s.session === session) || this.continuing.has(session)) return;
    if (refusedWhileDown(this.lemon, this.host)) return;
    this.continuing.add(session);
    const params = { session, change: newChangeId() };
    try {
      // What waits for an agent has a connection of its own (section 2.3).
      const calls = onDesktop(this.host) ? null : this.lemon.service.sessionCalls;
      if (calls) await calls.call("session.continue", params);
      else await hostCall(this.lemon, this.host, "session.continue", params);
    } catch (error) {
      const message = errorMessage(error);
      this.lemon.log.line(`session.continue failed: ${message}`);
      void notify.error(this.lemon.l10n.t("changes.revert.continueFailed", { message }));
    } finally {
      this.continuing.delete(session);
    }
    if (this.disposed) return;
    // The session works here again, so the next apply pauses it once more: the preview says so.
    if (this.lastState?.stage !== "applied") {
      await this.loadPreview(this.target, true);
      return;
    }
    await this.notePaused();
    await this.showPaused();
  }

  /** Shows `paused` in the state that is on the page. */
  private async showPaused(): Promise<void> {
    if (this.disposed || !this.lastState) return;
    const { paused: _, ...rest } = this.lastState;
    this.lastState = {
      ...rest,
      now: Date.now(),
      ...(this.paused.length > 0 ? { paused: this.paused } : {}),
    };
    if (this.ready) await this.post({ type: "state", rev: ++this.rev, state: this.lastState });
  }

  async apply(previewId: string, digest: string, retire: number[]): Promise<void> {
    const current = this.lastState;
    if (!current || current.preview.id !== previewId || current.preview.digest !== digest) {
      return;
    }
    // No write leaves while desktop's link is down (section 15.4).
    if (refusedWhileDown(this.lemon, this.host)) return;
    const change = this.changeIdFor(previewId, digest);
    const applying: RevertState = { ...current, now: Date.now(), stage: "applying" };
    this.lastState = applying;
    if (this.ready) await this.post({ type: "state", rev: ++this.rev, state: applying });

    let applied: ChangesMethods["revert.apply"]["result"];
    try {
      this.lastError = null;
      applied = await hostCall<ChangesMethods["revert.apply"]["result"]>(
        this.lemon,
        this.host,
        "revert.apply",
        {
          workspace: this.workspace,
          preview: previewId,
          digest,
          retire,
          change,
        },
        75_000, // allow up to 60 s for pausing a running agent + recheck + write
      );
    } catch (error) {
      const msg = errorMessage(error);
      this.lastError = msg;
      this.lemon.log.line(`revert.apply failed: ${msg}`);
      if (this.disposed) return;
      if (onDesktop(this.host) && isAway(error)) {
        // On its way as desktop's link dropped: the preview stays, the write is checked when
        // desktop is back, and a second Apply reuses the same change ID.
        this.lastState = current;
        if (this.ready) await this.post({ type: "state", rev: ++this.rev, state: current });
        sentAsDropped(this.lemon);
        return;
      }
      const answered = error instanceof HostError && error.answered;
      const again = this.unanswered !== null;
      this.unanswered = answered ? null : { preview: previewId, digest, retire };
      if (!onDesktop(this.host) && !answered) {
        // The preview stays under the host notice, with nothing under way, until the host is back.
        this.lastState = current;
        if (await this.postDown()) return;
        // It is back already, or took too long: asked once more.
        if (!again) {
          await this.apply(previewId, digest, retire);
          return;
        }
        this.unanswered = null;
      }
      // It wrote nothing, but the sessions that reached their pause point are paused.
      await this.notePaused();
      if (this.disposed) return;
      // Re-run preview on stale/conflict so the person sees what moved and the ways forward.
      await this.loadPreview(this.target, true);
      void notify.error(this.lemon.l10n.t("changes.revert.applyFailed", { message: msg }));
      return;
    }
    // The host answered: whatever fails from here on is no reason to send the apply again.
    try {
      await this.showApplied(applying, applied);
    } catch (error) {
      this.lemon.log.line(`After revert.apply: ${errorMessage(error)}`);
    }
  }

  /** What follows a revert the host applied: the result, the open documents, the paused sessions. */
  private async showApplied(
    applying: RevertState,
    applied: ChangesMethods["revert.apply"]["result"],
  ): Promise<void> {
    this.unanswered = null;
    if (this.disposed) return;
    const left = applied.partial ?? [];
    const done: RevertState = {
      ...applying,
      now: Date.now(),
      stage: "applied",
      result: {
        files: applied.files,
        episode: applied.episode,
        ...(applied.number === undefined ? {} : { number: applied.number }),
        ...(left.length > 0 ? { partial: left } : {}),
        ...(applied.staged ? { staged: applied.staged } : {}),
      },
    };
    this.lastState = done;
    if (this.ready) await this.post({ type: "state", rev: ++this.rev, state: done });
    if (!onDesktop(this.host)) this.lemon.service.pollNow();
    await this.reloadOpenDocuments(applying.preview, applied.files);
    const said = this.lemon.l10n.t("changes.revert.applied", { count: applied.files.length });
    if (left.length > 0) void notify.warning(this.leftAlone(said, left));
    else void notify.info(said);
    if (this.asked.length > 0 || this.paused.length > 0) {
      await this.notePaused();
      await this.showPaused();
    }
  }

  /** `Reverted 1 file. Left as they were: a.txt`, with the first names of many. */
  private leftAlone(said: string, left: readonly string[]): string {
    const paths = left.slice(0, 5).join(", ");
    const more = left.length - 5;
    return more > 0
      ? this.lemon.l10n.t("changes.revert.partialMore", { said, paths, count: more })
      : this.lemon.l10n.t("changes.revert.partial", { said, paths });
  }

  /**
   * Reloads the open, unedited documents of the files an apply wrote (docs/extension.md 4.3: what
   * reacts to a file changing outside VS Code never depends on the file watcher alone). VS Code
   * reloads an open document only on a file watcher event, and the OS can refuse the watch without
   * an error (the per-user inotify instance limit), so the editor would keep the reverted-away text.
   * `workbench.action.files.revert` reloads the active editor from disk; the Revert tab is shown
   * again afterwards.
   */
  private async reloadOpenDocuments(
    preview: RevertPreview,
    written: readonly string[],
  ): Promise<void> {
    const state = this.lemon.service.stateByWorkspace(this.workspace);
    if (!state) return;
    const root = rootOf(state);
    const key = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
    const paths = new Set(revertedPaths(root, preview, written).map(key));
    const stale: vscode.TextDocument[] = [];
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme !== "file" || doc.isDirty || doc.isClosed) continue;
      if (!paths.has(key(doc.uri.fsPath))) continue;
      try {
        if (showsOtherText(doc.getText(), await readFile(doc.uri.fsPath, "utf8"))) stale.push(doc);
      } catch {
        // Gone or unreadable: nothing to reload from.
      }
    }
    if (stale.length === 0) return;
    const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs);
    for (const doc of stale) {
      const tab = tabs.find(
        (t) =>
          t.input instanceof vscode.TabInputText && t.input.uri.toString() === doc.uri.toString(),
      );
      if (!tab) continue;
      try {
        await vscode.window.showTextDocument(doc, {
          viewColumn: tab.group.viewColumn,
          preserveFocus: false,
          preview: tab.isPreview,
        });
        await vscode.commands.executeCommand("workbench.action.files.revert");
      } catch (error) {
        this.lemon.log.line(
          `Could not reload ${doc.uri.fsPath} after the revert: ${errorMessage(error)}`,
        );
      }
    }
    if (!this.disposed) this.panel.reveal(this.panel.viewColumn, false);
  }

  async openSideBySide(index: number): Promise<void> {
    const preview = this.lastState?.preview;
    const file = preview?.files[index];
    if (!preview || !file) return;
    if (file.action === "refused" && file.conflict) {
      const left = this.diffContent.set(
        `${preview.id}:${index}:left`,
        file.conflict.left.lines.join("\n"),
      );
      const right = this.diffContent.set(
        `${preview.id}:${index}:right`,
        file.conflict.right.lines.join("\n"),
      );
      const title = this.lemon.l10n.t("changes.revert.diffTitle", {
        path: file.path,
        left: this.lemon.l10n.t("changes.revert.diffLeftTarget"),
        right: this.lemon.l10n.t("changes.revert.diffLeftNow"),
      });
      await vscode.commands.executeCommand("vscode.diff", left, right, title, { preview: true });
      return;
    }
    const left = this.diffContent.set(`${preview.id}:${index}:now`, file.current.text ?? "");
    const right = this.diffContent.set(`${preview.id}:${index}:after`, file.result?.text ?? "");
    const title = this.lemon.l10n.t("changes.revert.diffTitle", {
      path: file.path,
      left: this.lemon.l10n.t("changes.revert.diffLeftNow"),
      right: this.lemon.l10n.t("changes.revert.diffRightAfter"),
    });
    await vscode.commands.executeCommand("vscode.diff", left, right, title, { preview: true });
  }

  async receive(raw: unknown): Promise<void> {
    if (hostMessage(this.lemon, raw)) return;
    if (typeof raw !== "object" || raw === null) return;
    const m = raw as Record<string, unknown>;
    switch (m.type) {
      case "ready": {
        this.ready = true;
        await this.post(this.initMessage());
        if (await this.postDown()) return;
        if (this.lastState) {
          await this.post({ type: "state", rev: ++this.rev, state: this.lastState });
        } else if (this.lastError !== null) {
          // The preview failed and none is shown: it is asked for again with the same target.
          // Try again on the page that could not be shown posts `ready` (webview App.tsx, section
          // 6.10), and a page that became ready after the failure gets the preview or the reason.
          await this.loadPreview(this.target);
        }
        return;
      }
      case "revertPreview": {
        const target = parseRevertTarget(m.target);
        if (!target) return;
        await this.loadPreview(target);
        return;
      }
      case "revertApply": {
        if (
          typeof m.preview !== "string" ||
          !m.preview ||
          typeof m.digest !== "string" ||
          !m.digest ||
          !Array.isArray(m.retire) ||
          !m.retire.every((id) => isNonNegInt(id))
        ) {
          return;
        }
        await this.apply(m.preview, m.digest, m.retire as number[]);
        return;
      }
      case "showDiff": {
        if (!isNonNegInt(m.version)) return;
        await this.openSideBySide(m.version);
        return;
      }
      case "continue": {
        if (isNonNegInt(m.session)) await this.continueSession(m.session);
        return;
      }
      case "openTab": {
        if (m.tab === "changes") {
          const { host, workspace } = this;
          const scope = await this.changesScope();
          if (this.disposed) return;
          this.panel.dispose();
          await vscode.commands.executeCommand("lemon.openChanges", { host, workspace, scope });
        }
        return;
      }
      default:
        return;
    }
  }

  /**
   * What Changes shows after Cancel: what it showed when the revert was opened from it, else the
   * changes the revert is a part of. An edit opened from the editor or a timeline names its episode
   * by the number in the title; where the window holds no such episode, as of desktop, the host
   * says whose edit it is among the changes of its file, and those are shown when it does not
   * answer. Undefined when nothing is known: Changes opens as its command does.
   */
  private async changesScope(): Promise<ChangeScope | undefined> {
    const { target } = this;
    const known = this.scope ?? scopeOf(target);
    if (known) return known;
    const preview = this.lastState?.preview;
    const number = preview?.title.args["number"];
    const state =
      this.host === "local" ? this.lemon.service.stateByWorkspace(this.workspace) : undefined;
    const episode = state?.episodeList().find((e) => e.number === number);
    if (episode) return { episode: episode.id };
    const [file] = preview?.files ?? [];
    if (target.kind !== "edit" || !file) return undefined;
    const scope = { paths: [fileKey(file)] };
    try {
      const { files } = await hostCall<ChangesMethods["changes.list"]["result"]>(
        this.lemon,
        this.host,
        "changes.list",
        { workspace: this.workspace, scope },
      );
      const edit = files.flatMap((f) => f.edits).find((e) => e.event === target.event);
      if (edit)
        return edit.episode === null ? { session: edit.session } : { episode: edit.episode };
    } catch (error) {
      this.lemon.log.line(`The episode of an edit is not known: ${errorMessage(error)}`);
    }
    return scope;
  }

  dispose(): void {
    this.disposed = true;
    this.panel.dispose();
  }
}

let activePanels: RevertPanels | null = null;

/** The active RevertPanels controller of the running extension (for Changes tab and e2e tests). */
export function activeRevertPanels(): RevertPanels | null {
  return activePanels;
}

/** Resolves a workspace ID and relative path from a `vscode.Uri` or active text editor. */
function fileFromContext(
  lemon: Lemon,
  arg?: unknown,
): { workspace: string; tree: string; path: string } | null {
  const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
  if (!uri || uri.scheme !== "file") return null;
  const state = lemon.service.stateFor(uri);
  const root = state?.workspace?.root ?? state?.folder.path;
  if (!state?.id || !root) return null;
  const rel = hostPath(state, uri.fsPath, process.platform);
  if (!rel) return null;
  return { workspace: state.id, tree: state.tree, path: rel };
}

export function registerRevert(lemon: Lemon, deps: RevertDeps = {}): vscode.Disposable[] {
  const panels = new RevertPanels(lemon);
  activePanels = panels;

  const openTarget = async (workspace: string, target: RevertTarget, host?: string) => {
    await panels.open({ workspace, target, ...(host ? { host } : {}) });
  };

  return [
    panels,
    new vscode.Disposable(() => {
      if (activePanels === panels) activePanels = null;
    }),
    vscode.workspace.registerTextDocumentContentProvider(REVERT_DIFF_SCHEME, panels.diffContent),
    vscode.window.registerWebviewPanelSerializer(REVERT_VIEW_TYPE, panels.serializer()),

    vscode.commands.registerCommand("lemon.revertEdit", async (arg?: unknown) => {
      const o = typeof arg === "object" && arg !== null ? (arg as Record<string, unknown>) : null;
      // A lens or a hover link names the event; a timeline sends the target of its edit.
      const target = parseRevertTarget(o?.target);
      const event = target?.kind === "edit" ? target.event : o?.event;
      if (o && typeof o.workspace === "string" && isNonNegInt(event)) {
        const host = typeof o.host === "string" ? o.host : undefined;
        await openTarget(o.workspace, { kind: "edit", event }, host);
        return;
      }
      // Fallback: look up the edit at the active editor's cursor via journal.blame.
      const editor = vscode.window.activeTextEditor;
      const ctx = fileFromContext(lemon);
      if (!editor || !ctx) {
        void notify.info(lemon.l10n.t("changes.revert.noEdit"));
        return;
      }
      const blame = deps.blame
        ? await deps.blame.ensure(editor.document)
        : await lemon.service.journal?.call("journal.blame", {
            workspace: ctx.workspace,
            tree: ctx.tree,
            path: ctx.path,
            text: editor.document.getText(),
          });
      const line = editor.selection.active.line + 1;
      const range = blame?.ranges.find((r) => r.start <= line && line <= r.end && r.event !== null);
      if (!range || range.event === null) {
        void notify.info(lemon.l10n.t("changes.revert.noEdit"));
        return;
      }
      await openTarget(ctx.workspace, { kind: "edit", event: range.event });
    }),

    vscode.commands.registerCommand("lemon.revertFile", async (arg?: unknown) => {
      const o = typeof arg === "object" && arg !== null ? (arg as Record<string, unknown>) : null;
      // Direct target or ChangeTreeItem from sidebar `CHANGES` view.
      let named: { workspace: string; tree: string; path: string } | null = null;
      const host = typeof o?.host === "string" ? o.host : "local";
      if (o && typeof o.workspace === "string" && typeof o.path === "string") {
        const tree = typeof o.tree === "string" ? o.tree : "";
        named = { workspace: o.workspace, tree, path: o.path };
        if (isNonNegInt(o.episode) && o.episode > 0) {
          const target = { kind: "file", episode: o.episode, path: o.path, tree } as const;
          await openTarget(o.workspace, target, host);
          return;
        }
        if (isNonNegInt(o.session) && o.session > 0) {
          const target = { kind: "file", session: o.session, path: o.path, tree } as const;
          await openTarget(o.workspace, target, host);
          return;
        }
        if (typeof o.run === "string" && o.run.length > 0) {
          await openTarget(o.workspace, { kind: "file", run: o.run, path: o.path, tree }, host);
          return;
        }
      }
      // A file of the Project Map, the editor context menu (vscode.Uri) or the active editor.
      const ctx = named ?? fileFromContext(lemon, arg);
      if (!ctx) {
        void notify.info(lemon.l10n.t("changes.revert.noFile"));
        return;
      }
      try {
        const list = await hostCall<ChangesMethods["changes.list"]["result"]>(
          lemon,
          host,
          "changes.list",
          { workspace: ctx.workspace, scope: { paths: [ctx.path] } },
        );
        // The path alone names the file of every checkout: the one of the editor or of the map's
        // node is meant.
        const file = list.files.find((item) => item.path === ctx.path && item.tree === ctx.tree);
        // A file of the Project Map is named without a scope: what is undone is the newest work of
        // an agent on it, and a file with nothing to undo says why, as in Changes.
        if (named && file && file.revertable !== true) {
          const { language } = lemon.l10n;
          void notify.info(translateCoded(lemon.l10n.catalog(), file.revertable, language));
          return;
        }
        const last = file?.edits
          .filter((edit) => !named || (edit.actor !== "person" && edit.actor !== "git"))
          .at(-1);
        if (!file || !last) {
          void notify.info(lemon.l10n.t("changes.revert.noFile"));
          return;
        }
        const target: RevertTarget =
          last.episode !== null
            ? { kind: "file", episode: last.episode, path: file.path, tree: file.tree }
            : { kind: "file", session: last.session, path: file.path, tree: file.tree };
        await openTarget(ctx.workspace, target, host);
      } catch (error) {
        void notify.error(
          lemon.l10n.t("changes.revert.previewFailed", { message: errorMessage(error) }),
        );
      }
    }),

    vscode.commands.registerCommand("lemon.revertEpisode", async (arg?: unknown) => {
      const o = typeof arg === "object" && arg !== null ? (arg as Record<string, unknown>) : null;
      if (o && typeof o.workspace === "string") {
        // An episode's ID says nothing without its computer: desktop has its own.
        const host = typeof o.host === "string" ? o.host : undefined;
        const direct = parseRevertTarget(o.target);
        if (direct) {
          await openTarget(o.workspace, direct, host);
          return;
        }
        if (isNonNegInt(o.episode)) {
          await openTarget(o.workspace, { kind: "episode", episode: o.episode }, host);
          return;
        }
      }
      if (isNonNegInt(arg)) {
        const owner = lemon.service
          .stateList()
          .find(
            (s) => s.id && [...s.sessions.values()].some((sess) => sess.episodes.includes(arg)),
          );
        if (owner?.id) {
          await openTarget(owner.id, { kind: "episode", episode: arg });
          return;
        }
        const found = lemon.service.findEpisode(arg);
        if (found?.state.id) {
          await openTarget(found.state.id, { kind: "episode", episode: arg });
          return;
        }
      }
      const items = lemon.service
        .stateList()
        .filter((s) => s.id)
        .flatMap((s) => {
          if (s.sessions.size > 0) {
            return [...s.sessions.values()]
              .sort((a, b) => b.updated - a.updated)
              .flatMap((sess) =>
                [...sess.episodes].reverse().map((epId) => {
                  const number = s.episodes.get(epId)?.number;
                  const title = titleWords(lemon.l10n, sess) || writerName(lemon.l10n, sess);
                  return {
                    label: number === undefined ? title : `#${number} ${title}`,
                    description: `${writerName(lemon.l10n, sess)} · ${s.folder.name}`,
                    workspace: s.id as string,
                    episode: epId,
                  };
                }),
              );
          }
          return s
            .episodeList()
            .sort((a, b) => b.started - a.started || b.id - a.id)
            .map((ep) => ({
              label: `#${ep.number} ${titleWords(lemon.l10n, ep)}`,
              description: `${writerName(lemon.l10n, ep)} · ${s.folder.name}`,
              workspace: s.id as string,
              episode: ep.id,
            }));
        });
      if (items.length === 0) {
        void notify.info(lemon.l10n.t("changes.revert.noEpisode"));
        return;
      }
      const pick = await vscode.window.showQuickPick(items, {
        placeHolder: lemon.l10n.t("changes.revert.pickEpisode"),
      });
      if (pick) await openTarget(pick.workspace, { kind: "episode", episode: pick.episode });
    }),

    vscode.commands.registerCommand("lemon.revertSession", async (arg?: unknown) => {
      const o = typeof arg === "object" && arg !== null ? (arg as Record<string, unknown>) : null;
      if (o && typeof o.workspace === "string" && isNonNegInt(o.session)) {
        const host = typeof o.host === "string" ? o.host : undefined;
        await openTarget(o.workspace, { kind: "session", session: o.session }, host);
        return;
      }
      if (isNonNegInt(arg)) {
        const state = lemon.service.stateList().find((s) => s.id && s.sessions.has(arg));
        if (state?.id) {
          await openTarget(state.id, { kind: "session", session: arg });
          return;
        }
      }
      const items = lemon.service
        .stateList()
        .filter((s) => s.id)
        .flatMap((s) =>
          [...s.sessions.values()]
            .sort((a, b) => b.updated - a.updated)
            .map((sess) => ({
              label: sessionName(lemon.l10n, sess),
              description: `${writerName(lemon.l10n, sess)} · ${s.folder.name}`,
              workspace: s.id as string,
              session: sess.id,
            })),
        );
      if (items.length === 0) {
        void notify.info(lemon.l10n.t("changes.revert.noSession"));
        return;
      }
      const pick = await vscode.window.showQuickPick(items, {
        placeHolder: lemon.l10n.t("changes.revert.pickSession"),
      });
      if (pick) await openTarget(pick.workspace, { kind: "session", session: pick.session });
    }),

    vscode.commands.registerCommand("lemon.revertRun", async (arg?: unknown) => {
      const o = typeof arg === "object" && arg !== null ? (arg as Record<string, unknown>) : null;
      if (o && typeof o.workspace === "string" && typeof o.run === "string" && o.run) {
        const host = typeof o.host === "string" ? o.host : undefined;
        await openTarget(o.workspace, { kind: "run", run: o.run }, host);
        return;
      }
      const chosen = await pickRun(lemon, {
        of: (run) => run.applied !== null,
        which: "changes.revert.pickRun",
        none: "changes.revert.noRun",
      });
      if (chosen) await openTarget(chosen.workspace, { kind: "run", run: chosen.run }, chosen.host);
    }),

    vscode.commands.registerCommand("lemon.applyRevert", async () => {
      await panels.applyActive();
    }),
  ];
}
