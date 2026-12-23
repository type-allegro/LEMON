import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import * as vscode from "vscode";
import {
  activeVersions,
  LOCAL_HOST,
  NOT_STORED,
  openDiff,
  parseVersionUri,
  VERSION_SCHEME,
  versionUri,
  desktopAway,
  type VersionContent,
} from "./diff";
import type { DiffTarget } from "./editor";
import type { Lemon } from "./extension";
import { lensesFor, orderedLenses, setEditingNow, stepOf, type LensBlock } from "./codelens";
import { ACTOR_COLORS } from "./format";
import { relativeInside, topOf } from "./paths";
import { activeRemote, isAway, REMOTE_HOST } from "./remote";
import { hostCall } from "./remote/route";
import type { JournalEvent, JournalMethods, Session } from "./shared/journal";
import { isRunning } from "./shared/running";
import { treeOfEdit } from "./shared/tree";
import type { SessionWindow } from "./window";
import { isLemonTab } from "./window/tabs";

export const FOLLOW_COMMANDS = ["lemon.toggleFollow", "lemon.followDiff"] as const;
/**
 * The editor title action of section 6.8: `$(eye) Follow` while following and `$(eye-closed)` when
 * not, switched by the context `lemon.following`. Both run what `lemon.toggleFollow` runs.
 */
export const FOLLOW_TITLE_COMMANDS = [
  "lemon.toggleFollow.following",
  "lemon.toggleFollow.notFollowing",
] as const;

const QUIET_MS = 3000;
const OPEN_INTERVAL = 700;
const BURST_MS = 320;
/** How old the newest file of a running session may be to open when the session is selected. */
export const CATCH_UP_MS = 30_000;
/** How long a followed edit stays highlighted before the attribution bar takes over (section 6.8). */
export const HIGHLIGHT_MS = 10_000;
/** `showTextDocument` never takes focus and reuses the preview tab (FW1). */
export const FOLLOW_SHOW = { preview: true, preserveFocus: true } as const;

/** Follow is on for a driven session unless this session or the setting turned it off (FW6). */
export function followEnabled(
  settingEnabled: boolean,
  stored: boolean | undefined,
  control: string | null,
): boolean {
  return settingEnabled && (stored ?? control === "driven");
}

/** Changed lines of one edit, as 0-based editor lines (FW5). */
export function blameLines(
  ranges: readonly { event: number | null; start: number; end: number }[],
  eventId: number,
  lineCount: number,
): { start: number; end: number }[] {
  const last = Math.max(0, lineCount - 1);
  return ranges
    .filter((range) => range.event === eventId)
    .map((range) => ({
      start: Math.min(last, Math.max(0, range.start - 1)),
      end: Math.min(last, Math.max(0, range.end - 1)),
    }));
}

/** A desktop edit opens as a read-only `lemon-version:` document that names desktop (FW8). */
export function remoteFollowUri(
  workspace: string,
  version: number,
  path: string,
  tree = "",
): vscode.Uri {
  return versionUri(workspace, version, "after", path, REMOTE_HOST, tree);
}

/**
 * Whether an event of desktop is about a file of the followed project, as `insideWorkspace` says
 * it for a file of this computer: the host names a file outside the worktree by its full path, and
 * an edit that deleted its file left nothing to open.
 */
function opensThere({ event, path }: Location): boolean {
  if (/^([a-z]:)?[\\/]/i.test(path)) return false;
  const { detail, summary } = event;
  return !(detail.kind === "edit" && detail.added === 0 && summary.startsWith("Deleted "));
}

/** A local path is followed only when it sits inside a checkout this window is in. */
export function insideWorkspace(file: string, folders: readonly string[]): boolean {
  return folders.some((folder) => relativeInside(folder, file, process.platform) !== null);
}

/** Highlighted lines drop out after {@link HIGHLIGHT_MS}. */
export class LineHighlight {
  lines: { start: number; end: number }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  show(lines: { start: number; end: number }[], onClear: () => void): void {
    this.hide();
    this.lines = lines;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.lines = [];
      onClear();
    }, HIGHLIGHT_MS);
  }

  hide(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.lines = [];
  }
}

let quickInputs = 0;
export async function followWhileInput<T>(read: () => Thenable<T>): Promise<T> {
  quickInputs++;
  try {
    return await read();
  } finally {
    quickInputs--;
  }
}

/** Keeps the latest location while the editor is busy and opens at a bounded rate. */
export class FollowQueue<T> {
  private pending: { value: T; due: number } | null = null;
  private userAt = -Infinity;
  private openAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private opening = false;

  constructor(
    private readonly blocked: () => boolean,
    private readonly open: (value: T) => Promise<void>,
    private readonly now = Date.now,
  ) {}

  action(): void {
    this.userAt = this.now();
    this.schedule();
  }

  add(value: T): void {
    this.pending = { value, due: this.pending?.due ?? this.now() + BURST_MS };
    this.schedule();
  }

  /** A location that did not open waits again, unless a newer one does. */
  putBack(value: T): void {
    if (!this.pending) this.add(value);
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }

  private schedule(extra = 0): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.pending || this.opening) return;
    const now = this.now();
    const at = Math.max(
      this.pending.due,
      this.userAt + QUIET_MS,
      this.openAt + OPEN_INTERVAL,
      now + extra,
    );
    this.timer = setTimeout(() => void this.flush(), Math.max(0, at - now));
  }

  private async flush(): Promise<void> {
    this.timer = null;
    if (!this.pending) return;
    if (this.blocked()) {
      this.schedule(OPEN_INTERVAL);
      return;
    }
    const value = this.pending.value;
    this.pending = null;
    this.openAt = this.now();
    this.opening = true;
    try {
      await this.open(value);
    } finally {
      this.opening = false;
      this.schedule();
    }
  }
}

interface Location {
  event: JournalEvent;
  session: Session;
  path: string;
  /** The tree the path starts in: the session's own, or the worktree an edit names. */
  tree: string;
  version: number | null;
}

interface Highlight {
  editor: vscode.TextEditor;
  decorations: vscode.TextEditorDecorationType[];
  ranges: vscode.Range[];
  location: Location;
  mark: LineHighlight;
  /** The file its row says is being edited; null while the session does not run. */
  editing: string | null;
}

export function followedLocation(event: JournalEvent, session: Session): Location | null {
  if (event.session !== session.id || event.workspace !== session.workspace) return null;
  const { detail } = event;
  if (detail.kind === "edit") {
    const { path, version } = detail;
    return { event, session, path, tree: treeOfEdit(detail, session), version };
  }
  // Of the files one event read, the one it names last is the newest. A read that waits for its
  // approval, or was refused, read none.
  const read = detail.kind === "read" && !detail.notRead ? detail.paths.at(-1) : undefined;
  return read ? { event, session, path: read, tree: session.tree, version: null } : null;
}

/** An editor group, and whether a LEMON tab is in front in it. */
export interface FollowGroup {
  column: vscode.ViewColumn;
  lemon: boolean;
}

/**
 * The group a followed file opens in: beside the session window, else the active group. A LEMON tab
 * in front there is not covered: the file goes to the group Follow used last (`last`), else to the
 * next one on the right that shows no LEMON tab, else to a new one.
 */
export function followColumn(
  windowColumn: vscode.ViewColumn | undefined,
  groups: readonly FollowGroup[],
  active: vscode.ViewColumn,
  last?: vscode.ViewColumn,
): vscode.ViewColumn {
  const right = groups
    .filter((group) => group.column > (windowColumn ?? active))
    .sort((a, b) => a.column - b.column);
  const wanted =
    windowColumn === undefined
      ? active
      : (right[0]?.column ?? ((windowColumn + 1) as vscode.ViewColumn));
  const at = (column: vscode.ViewColumn) => groups.find((group) => group.column === column);
  if (!at(wanted)?.lemon) return wanted;
  if (last !== undefined && at(last)?.lemon === false) return last;
  return (
    right.find((group) => !group.lemon)?.column ??
    ((Math.max(...groups.map((group) => group.column)) + 1) as vscode.ViewColumn)
  );
}

class FileFollower implements vscode.Disposable, vscode.CodeLensProvider {
  private selection: Session | null = null;
  private after = 0;
  /** desktop: the newest event followed, by ID; an older one that changes later is not followed. */
  private newest = 0;
  private recent: Location | null = null;
  /** The session the window showed last (host and ID), whether or not Follow follows it. */
  private shown: string | null = null;
  /** The session was just selected, and its newest file is still to be looked at. */
  private catchUp = false;
  /** Where the last followed file opened. */
  private used: { uri: string; column: vscode.ViewColumn } | null = null;
  private readonly highlights = new Map<string, Highlight>();
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;
  private readonly subscriptions: vscode.Disposable[];
  private readonly queue = new FollowQueue<Location>(
    () => this.blocked(),
    (location) => this.open(location),
  );

  constructor(
    private readonly lemon: Lemon,
    private readonly window: SessionWindow,
    private readonly content: VersionContent,
  ) {
    const toggle = async () => {
      const session = window.state.selected?.session;
      if (session) await window.setFollow(session, !window.following(session));
      else window.open();
    };
    this.subscriptions = [
      window.onDidChange(() => this.handleEvents()),
      lemon.service.onDidChange(() => this.handleEvents()),
      // The lens above a followed edit speaks the chosen language, and changes with it (section 6.13).
      lemon.l10n.onDidChange(() => this.emitter.fire()),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.reason !== undefined || !event.contentChanges.length) return;
        // A read-only document gets its text from LEMON: nobody typed.
        if (event.document.uri.scheme === VERSION_SCHEME) return;
        if (vscode.window.visibleTextEditors.some((editor) => editor.document === event.document))
          this.queue.action();
      }),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (
          event.kind === vscode.TextEditorSelectionChangeKind.Keyboard ||
          event.kind === vscode.TextEditorSelectionChangeKind.Mouse
        )
          this.queue.action();
      }),
      // Files of this computer have their one lens row from ./editor.ts (`setEditingNow`).
      vscode.languages.registerCodeLensProvider({ scheme: VERSION_SCHEME }, this),
      vscode.commands.registerCommand("lemon.toggleFollow", toggle),
      ...FOLLOW_TITLE_COMMANDS.map((id) => vscode.commands.registerCommand(id, toggle)),
      vscode.commands.registerCommand("lemon.followDiff", async () => {
        const recent = this.recent;
        if (recent?.version !== null && recent?.version !== undefined) {
          const { workspace, host } = recent.session;
          await openDiff(content, workspace, recent.version, undefined, host);
        }
      }),
    ];
  }

  /**
   * The events Follow reads: this computer's from the service, desktop's from the session window,
   * which reads the newest events of the selected desktop session over the link whether its tab is
   * visible or not. In the order of their changes; null when the workspace is not known.
   */
  private events(session: Session): readonly JournalEvent[] | null {
    if (session.host === LOCAL_HOST)
      return this.lemon.service.stateByWorkspace(session.workspace)?.events ?? null;
    return [...(this.window.state.selected?.events ?? [])].sort((a, b) => a.seq - b.seq);
  }

  /** Whether the session is still the one Follow follows. A session ID counts per host. */
  private follows(session: Session): boolean {
    return (
      this.selection?.id === session.id &&
      this.selection.host === session.host &&
      this.window.following(session)
    );
  }

  /** The file a highlighted edit is editing now; null once its session does not run. */
  private editingNow({ session, path }: Location): string | null {
    const shown = this.window.state.selected?.session;
    const now = shown?.id === session.id && shown.host === session.host ? shown : session;
    return isRunning(now) ? path : null;
  }

  /** The rows of the highlighted edits follow their session: `Editing` leaves when the turn ends. */
  private refreshEditing(): void {
    for (const [key, highlight] of this.highlights) {
      const path = this.editingNow(highlight.location);
      if (path === highlight.editing) continue;
      highlight.editing = path;
      setEditingNow(key, { event: highlight.location.event.id, path });
      this.emitter.fire();
    }
  }

  private handleEvents(): void {
    this.refreshEditing();
    const session = this.window.state.selected?.session ?? null;
    const enabled = session && this.window.following(session);
    const shown = session && `${session.host}:${session.id}`;
    if (shown !== this.shown) this.catchUp = true;
    this.shown = shown;
    // Switching Follow on for the selected session starts with the next file.
    if (!enabled) this.catchUp = false;
    const events = enabled ? this.events(session) : null;
    if (!enabled || !events) {
      if (this.selection) {
        this.selection = null;
        this.queue.clear();
        this.clearHighlights();
        void vscode.commands.executeCommand("setContext", "lemon.following", false);
      }
      return;
    }
    if (this.selection?.id !== session.id || this.selection.host !== session.host) {
      this.queue.clear();
      this.clearHighlights();
      this.selection = session;
      // What happened before the session was selected is not followed, but for the file a running
      // session works on now (`newestNow`). Its events may still be on their way, from desktop or
      // after a start of VS Code: the session's own number says what came before.
      const read = session.host === LOCAL_HOST ? (events.at(-1)?.seq ?? 0) : 0;
      this.after = Math.max(read, session.seq);
      this.newest = session.seq;
      void vscode.commands.executeCommand("setContext", "lemon.following", true);
    }
    let added = false;
    for (const event of events) {
      if (event.seq <= this.after) continue;
      this.after = event.seq;
      const location = followedLocation(event, session);
      if (!location) continue;
      if (session.host !== LOCAL_HOST) {
        if (event.id < this.newest || !opensThere(location)) continue;
        this.newest = event.id;
      }
      this.queue.add(location);
      added = true;
    }
    if (!this.catchUp || !events.some((event) => event.session === session.id)) return;
    this.catchUp = false;
    const location = added ? null : this.newestNow(events, session);
    if (location) this.queue.add(location);
  }

  /**
   * The newest file a running session edited or read before it was selected, when that was in its
   * running episode and within {@link CATCH_UP_MS}: the first edit after a start often comes with
   * the session itself.
   */
  private newestNow(events: readonly JournalEvent[], session: Session): Location | null {
    let newest: Location | null = null;
    for (const event of events) {
      const location = followedLocation(event, session);
      if (location && event.id > (newest?.event.id ?? 0)) newest = location;
    }
    if (!newest || !isRunning(session)) return null;
    const desktop = session.host !== LOCAL_HOST;
    const { episode: id, at } = newest.event;
    const episode = desktop
      ? this.window.state.selected?.episodes.find((item) => item.id === id)
      : this.lemon.service.stateByWorkspace(session.workspace)?.episodes.get(id ?? 0);
    // desktop's times are on desktop's clock.
    const now = Date.now() + (desktop ? (activeRemote()?.link.clockOffsetMs ?? 0) : 0);
    if (episode?.state !== "running" || now - at > CATCH_UP_MS) return null;
    return desktop && !opensThere(newest) ? null : newest;
  }

  private column(): vscode.ViewColumn {
    const { all, activeTabGroup } = vscode.window.tabGroups;
    // The columns are numbered anew when a group closes: the file says which group it was.
    const { used } = this;
    const holding = all.filter((group) =>
      group.tabs.some((tab) => {
        const { uri } = (tab.input ?? {}) as { uri?: vscode.Uri };
        return used !== null && uri?.toString() === used.uri;
      }),
    );
    const last = holding.find((group) => group.viewColumn === used?.column) ?? holding[0];
    return followColumn(
      this.window.viewColumn,
      all.map((group) => ({ column: group.viewColumn, lemon: isLemonTab(group.activeTab) })),
      activeTabGroup.viewColumn,
      last?.viewColumn ?? used?.column,
    );
  }

  private blocked(): boolean {
    // While desktop is away nothing of it opens; the newest file does once it is back.
    if (this.selection && this.selection.host !== LOCAL_HOST && desktopAway()) return true;
    const group = vscode.window.tabGroups.all.find((item) => item.viewColumn === this.column());
    return quickInputs > 0 || !!group?.activeTab?.isDirty || !!group?.activeTab?.isPinned;
  }

  /** The file on this computer, when it is in a folder of this window. */
  private async localUri({ session, path, tree }: Location): Promise<vscode.Uri | null> {
    const state = this.lemon.service.stateByWorkspace(session.workspace);
    if (!state?.workspace) return null;
    const full = await realpath(resolve(state.workspace.root, tree, path));
    const tops = this.lemon.service.stateList().map(topOf);
    return insideWorkspace(full, tops) ? vscode.Uri.file(full) : null;
  }

  /**
   * The read-only document of a file of desktop: the version an edit stored, else (a read, or an
   * edit whose version nobody stored) the file as it is on desktop now.
   */
  private async desktopUri(location: Location): Promise<vscode.Uri | null> {
    const { session, path, tree, version, event } = location;
    const { workspace, host } = session;
    if (version !== null) return remoteFollowUri(workspace, version, path, tree);
    const uri = await this.content.fileUri({ host, workspace, tree, path });
    // A search is a read too, and its path may be a folder: a host that cannot give the file's
    // text now has only the event's own words to tell the two apart.
    const search = event.detail.kind === "read" && !event.summary.startsWith("Read ");
    return search && parseVersionUri(uri)?.version === NOT_STORED ? null : uri;
  }

  /** Whether the file may show now. One that has to wait goes back to the queue. */
  private mayShow(location: Location): boolean {
    if (!this.follows(location.session)) return false;
    if (!this.blocked()) return true;
    this.queue.putBack(location);
    return false;
  }

  private async open(location: Location): Promise<void> {
    const { session, path, tree, version, event } = location;
    const desktop = session.host !== LOCAL_HOST;
    try {
      const uri = await (desktop ? this.desktopUri(location) : this.localUri(location));
      if (!uri || !this.mayShow(location)) return;
      // The text of a file of desktop takes a moment, and the person may take the tick off, or go
      // on typing in that group, before it is there.
      const document = await vscode.workspace.openTextDocument(uri);
      if (!this.mayShow(location)) return;
      const column = this.column();
      const editor = await vscode.window.showTextDocument(document, {
        viewColumn: column,
        ...FOLLOW_SHOW,
      });
      this.used = { uri: uri.toString(), column: editor.viewColumn ?? column };
      if (version === null || !this.follows(session) || activeVersions()?.hasNoText(uri)) return;
      const params = {
        workspace: session.workspace,
        tree,
        path,
        text: editor.document.getText(),
      };
      const answer = desktop
        ? await hostCall<JournalMethods["journal.blame"]["result"]>(
            this.lemon,
            session.host,
            "journal.blame",
            params,
          )
        : await this.lemon.service.journal?.call("journal.blame", params);
      const ranges = blameLines(answer?.ranges ?? [], event.id, editor.document.lineCount).map(
        (line) => new vscode.Range(line.start, 0, line.end, 0),
      );
      if (ranges.length > 0 && this.follows(session)) this.decorate(editor, ranges, location);
    } catch (error) {
      // The link dropped under it: the document that is open stays, and this file, or a newer one,
      // opens once desktop is back.
      if (desktop && (isAway(error) || desktopAway()) && this.follows(session))
        this.queue.putBack(location);
      this.lemon.log.line(`Follow files: ${String(error)}`);
    }
  }

  private decorate(editor: vscode.TextEditor, ranges: vscode.Range[], location: Location): void {
    const key = editor.document.uri.toString();
    this.clearHighlight(key);
    const lines = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor("diffEditor.insertedLineBackground"),
      borderWidth: "0 0 0 2px",
      borderStyle: "solid",
      borderColor: new vscode.ThemeColor(ACTOR_COLORS[location.session.actor]),
      overviewRulerColor: new vscode.ThemeColor(ACTOR_COLORS[location.session.actor]),
    });
    // High Contrast themes have no background for inserted lines but a border, and the others a
    // background but no border: a color a theme leaves out is drawn transparent, so the frame is
    // seen where the background is not, also when the theme changes while the lines are marked.
    const [top, right, bottom] = ["1px 0 0 0", "0 1px 0 0", "0 0 1px 0"].map((borderWidth) =>
      vscode.window.createTextEditorDecorationType({
        isWholeLine: true,
        borderWidth,
        borderStyle: "solid",
        borderColor: new vscode.ThemeColor("diffEditor.insertedTextBorder"),
      }),
    ) as [
      vscode.TextEditorDecorationType,
      vscode.TextEditorDecorationType,
      vscode.TextEditorDecorationType,
    ];
    const line = (at: number) => new vscode.Range(at, 0, at, 0);
    editor.setDecorations(lines, ranges);
    editor.setDecorations(
      top,
      ranges.map((range) => line(range.start.line)),
    );
    editor.setDecorations(right, ranges);
    editor.setDecorations(
      bottom,
      ranges.map((range) => line(range.end.line)),
    );
    editor.revealRange(ranges[0]!, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    const mark = new LineHighlight();
    mark.show(
      ranges.map((range) => ({ start: range.start.line, end: range.end.line })),
      () => this.clearHighlight(key),
    );
    const decorations = [lines, top, right, bottom];
    const editing = this.editingNow(location);
    this.highlights.set(key, { editor, decorations, ranges, location, mark, editing });
    this.recent = location;
    setEditingNow(key, { event: location.event.id, path: editing });
    this.emitter.fire();
  }

  /**
   * The lens of a followed edit in a `lemon-version` document (a desktop session's file). One row:
   * the lens of section 6.9, which says `Editing <path>` while the session runs and no step says
   * more, from what the window holds of the session. ./editor.ts, which is told what is edited now (`setEditingNow`),
   * leaves this row out and gives the rows of the other lines, and gives a file of this computer
   * all of them, so that no line carries two sets of Why?, Diff and Revert this edit.
   */
  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const highlight = this.highlights.get(document.uri.toString());
    if (!highlight || !vscode.workspace.getConfiguration("lemon").get("editor.codeLens", true))
      return [];
    const { session, event, path, version } = highlight.location;
    const selected = this.window.state.selected;
    const l = this.lemon.l10n;
    const range = highlight.ranges[0]!;
    const block: LensBlock = {
      start: range.start.line + 1,
      end: range.end.line + 1,
      session: session.id,
      episode: event.episode,
      actor: session.actor,
      event: event.id,
      at: event.at,
      confidence: null,
      unattributed: false,
      ranges: [],
    };
    return orderedLenses(
      lensesFor(block, {
        uri: document.uri,
        host: session.host,
        workspace: session.workspace,
        path,
        episode: selected?.episodes.find((item) => item.id === event.episode),
        tool: session.tool,
        now: Date.now(),
        lineCount: document.lineCount,
        l,
        step: stepOf(selected?.steps ?? [], event.episode, event.id, event.at, l),
        editing: highlight.editing ?? undefined,
        diffArgs: [
          {
            host: session.host,
            workspace: session.workspace,
            event: event.id,
            episode: event.episode,
            path,
            ...(version === null ? {} : { version }),
          } satisfies DiffTarget,
        ],
      }),
    );
  }

  private clearHighlight(key: string): void {
    const highlight = this.highlights.get(key);
    if (!highlight) return;
    highlight.mark.hide();
    for (const decoration of highlight.decorations) decoration.dispose();
    this.highlights.delete(key);
    setEditingNow(key, undefined);
    this.emitter.fire();
  }

  private clearHighlights(): void {
    for (const key of this.highlights.keys()) this.clearHighlight(key);
    this.recent = null;
  }

  dispose(): void {
    this.queue.clear();
    this.clearHighlights();
    this.emitter.dispose();
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}

export function registerFollow(
  lemon: Lemon,
  window: SessionWindow,
  content: VersionContent,
): vscode.Disposable[] {
  return [new FileFollower(lemon, window, content)];
}
