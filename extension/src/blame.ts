// Blame of open files: requested on open, save and edit (debounced 400 ms, at most once per second
// per file), when a file shows and when the journal has something new, and kept for the CodeLens,
// hover and gutter providers. A file of desktop, shown as a
// read-only `lemon-version:` document, is asked over desktop's link (section 6.9).
import * as vscode from "vscode";
import { activeVersions, desktopFileOf, LOCAL_HOST, VERSION_SCHEME } from "./diff";
import type { Journal } from "./journal";
import { hostPath } from "./paths";
import { activeRemote, onDidChangeRemote } from "./remote";
import type { LemonService } from "./service";
import type { BlameRange } from "./shared/journal";

/**
 * Who wrote lines `start`..`end`, as `journal.blame` sends it (sections 13.8, 18 and 22.2). Lines
 * changed outside LEMON's view have no event, session, episode, actor or time; lines of an event
 * before its session's first instruction have a session and no episode.
 */
export type AttributedRange = BlameRange;

export interface BlameEntry {
  ranges: AttributedRange[];
  known: boolean;
  /** `document.version` the text had when it was sent. */
  version: number;
}

export interface BlameTarget {
  /** `local`, or desktop for a document of a file of desktop. */
  host: string;
  workspace: string;
  tree: string;
  path: string;
}

export const DEBOUNCE_MS = 400;
export const MIN_INTERVAL_MS = 1000;
const MAX_CHARS = 2 * 1024 * 1024;

/**
 * The journal that knows a file of `host`: this computer's host's, or desktop's over its link.
 * Null while that host does not answer.
 */
export function journalOf(
  service: Pick<LemonService, "journal">,
  host: string,
): Pick<Journal, "call"> | null {
  if (host === LOCAL_HOST) return service.journal;
  const remote = activeRemote();
  if (!remote || remote.link.state !== "connected") return null;
  const client = remote.client();
  const call = (method: string, params: Record<string, unknown>, timeoutMs?: number) =>
    client.call(method, params, timeoutMs);
  return { call: call as Journal["call"] };
}

/** Milliseconds to wait: the debounce, but never less than a second after the last request. */
export function requestDelay(
  debounce: number,
  lastRequest: number | undefined,
  now: number,
): number {
  const last = lastRequest ?? Number.NEGATIVE_INFINITY;
  return Math.max(0, debounce, last + MIN_INTERVAL_MS - now);
}

export class BlameManager implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange: vscode.Event<vscode.Uri> = this.emitter.event;
  private readonly entries = new Map<string, BlameEntry>();
  private readonly lastRequest = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly seen = new Map<string, number>();
  /** Counts the times the journal had something new: an older answer may lack it. */
  private round = 0;
  private readonly subscriptions: { dispose(): unknown }[] = [];
  private desktopConnected = false;

  constructor(
    private readonly service: LemonService,
    private readonly now: () => number = Date.now,
  ) {
    this.subscriptions.push(
      onDidChangeRemote(() => this.onDesktopChange()),
      vscode.workspace.onDidOpenTextDocument((doc) => this.request(doc, 0)),
      vscode.workspace.onDidSaveTextDocument((doc) => this.request(doc, 0)),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.contentChanges.length > 0) this.request(e.document, DEBOUNCE_MS);
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        const key = doc.uri.toString();
        this.entries.delete(key);
        this.lastRequest.delete(key);
        const t = this.timers.get(key);
        if (t) clearTimeout(t);
        this.timers.delete(key);
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor && !this.entries.has(editor.document.uri.toString())) {
          this.request(editor.document, 0);
        }
      }),
      vscode.window.onDidChangeVisibleTextEditors((editors) => {
        for (const { document } of editors)
          if (!this.entries.has(document.uri.toString())) this.request(document, 0);
      }),
      service.onDidChange(() => this.onServiceChange()),
    );
    for (const doc of vscode.workspace.textDocuments) this.request(doc, 0);
  }

  /** Where in the journal a document lives, or undefined when it is not tracked. */
  target(doc: vscode.TextDocument): BlameTarget | undefined {
    if (doc.uri.scheme === VERSION_SCHEME) {
      const file = desktopFileOf(doc.uri);
      // A document that says why it has no text holds no line of the file.
      if (!file || activeVersions()?.hasNoText(doc.uri)) return undefined;
      const { host, workspace, tree, path } = file;
      return { host, workspace, tree, path };
    }
    if (doc.uri.scheme !== "file") return undefined;
    const state = this.service.stateFor(doc.uri);
    if (!state?.workspace) return undefined;
    const path = hostPath(state, doc.uri.fsPath, process.platform);
    if (!path) return undefined;
    return { host: LOCAL_HOST, workspace: state.workspace.id, tree: state.tree, path };
  }

  get(doc: vscode.TextDocument): BlameEntry | undefined {
    return this.entries.get(doc.uri.toString());
  }

  /** The entry of `doc`, requesting it first when there is none. */
  async ensure(doc: vscode.TextDocument): Promise<BlameEntry | undefined> {
    const key = doc.uri.toString();
    const have = this.entries.get(key);
    if (have) return have;
    if (!this.target(doc)) return undefined;
    const pending = this.inflight.get(key) ?? this.fetch(doc);
    await pending;
    return this.entries.get(key);
  }

  /** Ask for blame after `delay` ms, never sooner than a second after the last request. */
  request(doc: vscode.TextDocument, delay: number): void {
    if (doc.uri.scheme !== "file" && !this.target(doc)) return;
    const key = doc.uri.toString();
    const wait = requestDelay(delay, this.lastRequest.get(key), this.now());
    const old = this.timers.get(key);
    if (old) clearTimeout(old);
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        void this.fetch(doc);
      }, wait),
    );
  }

  private fetch(doc: vscode.TextDocument): Promise<void> {
    const key = doc.uri.toString();
    const running = this.inflight.get(key);
    if (running) return running;
    const target = this.target(doc);
    const journal = target && journalOf(this.service, target.host);
    if (!target || !journal || doc.isClosed) return Promise.resolve();
    const text = doc.getText();
    if (text.length > MAX_CHARS) return Promise.resolve();
    this.lastRequest.set(key, this.now());
    const version = doc.version;
    const round = this.round;
    const job = (async () => {
      try {
        const result = await journal.call(
          "journal.blame",
          { workspace: target.workspace, tree: target.tree, path: target.path, text },
          8000,
        );
        this.entries.set(key, { ranges: result.ranges, known: result.known, version });
        this.emitter.fire(doc.uri);
      } catch (error) {
        this.service.log.line(
          `Blame failed for ${target.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        this.inflight.delete(key);
        // The text or the journal of this computer changed while the host answered.
        const late = doc.uri.scheme === "file" && this.round !== round;
        if (!doc.isClosed && (doc.version !== version || late)) this.request(doc, DEBOUNCE_MS);
      }
    })();
    this.inflight.set(key, job);
    return job;
  }

  /**
   * The host has new events or just connected: refresh what is visible. A file that is open and not
   * seen (a tab behind another one, a file an agent's editor opened) loses its answer, which may be
   * from before the edit the events tell of, and is asked for again when it shows.
   */
  private onServiceChange(): void {
    let changed = false;
    for (const state of this.service.stateList()) {
      const seq = state.events[state.events.length - 1]?.seq ?? 0;
      const key = state.folder.uri.toString();
      if (this.seen.get(key) !== seq) {
        this.seen.set(key, seq);
        changed = true;
      }
    }
    const visible = new Set<string>();
    for (const editor of vscode.window.visibleTextEditors) {
      const doc = editor.document;
      if (doc.uri.scheme !== "file") continue;
      visible.add(doc.uri.toString());
      if (changed || !this.entries.has(doc.uri.toString())) this.request(doc, 0);
    }
    if (!changed) return;
    this.round += 1;
    for (const doc of vscode.workspace.textDocuments) {
      const key = doc.uri.toString();
      if (doc.uri.scheme === "file" && !visible.has(key)) this.entries.delete(key);
    }
  }

  /** desktop answers again: ask for what could not be asked of its visible files. */
  private onDesktopChange(): void {
    const connected = activeRemote()?.link.state === "connected";
    if (connected === this.desktopConnected) return;
    this.desktopConnected = connected;
    if (!connected) return;
    for (const { document } of vscode.window.visibleTextEditors) {
      if (document.uri.scheme === VERSION_SCHEME && !this.entries.has(document.uri.toString()))
        this.request(document, 0);
    }
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    for (const s of this.subscriptions) s.dispose();
    this.emitter.dispose();
  }
}
