// The read-only documents of scheme lemon-version (docs/extension.md sections 6.8 and 6.9): a stored
// version of a file, served from journal.version, and a file of desktop as it is there now, served
// from journal.file. The URI names the host the text is read from; one without a host is of this
// computer. The diffs open between two of them.
import * as vscode from "vscode";
import type { Lemon } from "./extension";
import { notify } from "./notify";
import { activeRemote, isAway, onDidChangeRemote, REMOTE_HOST } from "./remote";
import type { ChangesMethods } from "./shared/changes";
import type { JournalMethods, Version } from "./shared/journal";

export const VERSION_SCHEME = "lemon-version";
export const LOCAL_HOST = "local";
/** The version of a file its host has no stored text of: the document says so. */
export const NOT_STORED = 0;

export type Side = "before" | "after";

interface Loaded {
  version: Version;
  text: string | null;
  previous: string | null;
  /** The host cannot say what the file was before this version. */
  unrecorded?: true;
}

/** A file of a workspace of a host. `path` is relative to `tree`, "" for the workspace's folder. */
export interface HostFile {
  host: string;
  workspace: string;
  tree: string;
  path: string;
}

type FileNow = JournalMethods["journal.file"]["result"];

/** What a `lemon-version:` URI names: a stored version, or (`null`) the file as it is now. */
export interface VersionDocument extends HostFile {
  version: number | null;
  side: Side;
}

function documentUri(file: HostFile, version: number | "now", side: Side): vscode.Uri {
  const { host, workspace, tree, path } = file;
  return vscode.Uri.from({
    scheme: VERSION_SCHEME,
    path: "/" + path.replace(/^\/+/, ""),
    query:
      `ws=${encodeURIComponent(workspace)}&v=${version}&side=${side}` +
      (host === LOCAL_HOST ? "" : `&host=${encodeURIComponent(host)}`) +
      (tree === "" ? "" : `&tree=${encodeURIComponent(tree)}`),
  });
}

/**
 * `lemon-version:/<path>?ws=<id>&v=<version>&side=<before|after>`, then `&host=<host>` for a file
 * that is not of this computer and `&tree=<worktree>` for one of a worktree.
 */
export function versionUri(
  workspace: string,
  version: number,
  side: Side,
  path: string,
  host = LOCAL_HOST,
  tree = "",
): vscode.Uri {
  return documentUri({ host, workspace, tree, path }, version, side);
}

export function parseVersionUri(uri: vscode.Uri): VersionDocument | null {
  const params = new URLSearchParams(uri.query);
  const workspace = params.get("ws");
  const host = params.get("host") ?? LOCAL_HOST;
  const now = params.get("v") === "now";
  const version = Number(params.get("v"));
  const side = params.get("side");
  if (!workspace || (side !== "before" && side !== "after")) return null;
  if (host !== LOCAL_HOST && host !== REMOTE_HOST) return null;
  // A file of this computer opens as itself: only desktop's has a document for its text now.
  if (now ? host === LOCAL_HOST : !Number.isInteger(version)) return null;
  return {
    host,
    workspace,
    tree: params.get("tree") ?? "",
    path: uri.path.replace(/^\/+/, ""),
    version: now ? null : version,
    side,
  };
}

/** The file of desktop whose text (not its text before an edit) a document shows, if one. */
export function desktopFileOf(uri: vscode.Uri): VersionDocument | null {
  const named = uri.scheme === VERSION_SCHEME ? parseVersionUri(uri) : null;
  return named && named.host !== LOCAL_HOST && named.side === "after" ? named : null;
}

/** Whether desktop's host has `method`: an older one has not every method. */
function desktopHas(method: string): boolean {
  return activeRemote()?.link.methods?.includes(method) ?? false;
}

/** Whether desktop is paired and its link is not connected now. */
export function desktopAway(): boolean {
  const remote = activeRemote();
  return remote !== null && remote.link.state !== "connected";
}

let active: VersionContent | null = null;

/** The documents of the running extension, for the tabs that open a file of desktop. */
export function activeVersions(): VersionContent | null {
  return active;
}

const KEPT = 40;
/** A file read this short a time ago is not read again for the document that opens on it. */
const JUST_READ_MS = 5000;

/** Keeps the newest `KEPT` entries of a map. */
function keep<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  if (map.size >= KEPT) map.delete(map.keys().next().value as string);
  map.set(key, value);
}

export class VersionContent implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly cache = new Map<string, Loaded>();
  /** The files of desktop shown as they are now, by URI, and when each was read. */
  private readonly files = new Map<string, FileNow & { at: number }>();
  /** The documents that show a sentence of LEMON in the place of a text, by URI. */
  private readonly sentences = new Map<string, { uri: vscode.Uri; waits: boolean }>();
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;
  private readonly subscriptions: { dispose(): unknown }[];

  constructor(private readonly lemon: Pick<Lemon, "service" | "l10n">) {
    active = this;
    this.subscriptions = [
      onDidChangeRemote(() => this.returned()),
      lemon.l10n.onDidChange(() => {
        for (const { uri } of [...this.sentences.values()]) this.emitter.fire(uri);
      }),
    ];
  }

  get l10n(): Lemon["l10n"] {
    return this.lemon.l10n;
  }

  /** desktop is back: the stored tabs that wait for it read their text. */
  private returned(): void {
    if (activeRemote()?.link.state !== "connected") return;
    for (const { uri, waits } of [...this.sentences.values()]) if (waits) this.emitter.fire(uri);
  }

  private async desktop<R>(method: string, params: Record<string, unknown>): Promise<R> {
    const remote = activeRemote();
    if (!remote) throw new Error(this.lemon.l10n.t("remote.retry.none"));
    return (await remote.client().call(method, params, 10_000)) as R;
  }

  async load(workspace: string, id: number, host = LOCAL_HOST): Promise<Loaded> {
    // A workspace ID is a hash of the folder's path on its own host, and version IDs count per
    // host: the same two numbers name another file on the other computer.
    const key = `${host}:${workspace}:${id}`;
    const have = this.cache.get(key);
    if (have) return have;
    let loaded: Loaded;
    if (host === LOCAL_HOST) {
      const journal = this.lemon.service.journal;
      if (!journal) throw new Error(this.lemon.l10n.t("changes.error.noHost"));
      loaded = await journal.call("journal.version", { workspace, id }, 10_000);
    } else {
      loaded = await this.desktop<Loaded>("journal.version", { workspace, id });
    }
    // Versions never change, but keep the cache small.
    keep(this.cache, key, loaded);
    return loaded;
  }

  private async readFile(file: HostFile, key: string): Promise<FileNow> {
    const { workspace, tree, path } = file;
    const now = await this.desktop<FileNow>("journal.file", {
      workspace,
      path,
      ...(tree === "" ? {} : { tree }),
    });
    keep(this.files, key, { ...now, at: Date.now() });
    return now;
  }

  /**
   * The document of a file of desktop: the file as it is there now, read before the document opens,
   * so that nothing opens when it cannot be read. A host without `journal.file` gives the newest
   * version it stored of the file, else `NOT_STORED`, whose document says there is no text.
   */
  async fileUri(file: HostFile): Promise<vscode.Uri> {
    if (desktopHas("journal.file")) {
      const uri = documentUri(file, "now", "after");
      const key = uri.toString();
      const before = this.files.get(key);
      const now = await this.readFile(file, key);
      // A document that is open already gets the new text.
      if (before && (before.text !== now.text || before.hash !== now.hash)) this.emitter.fire(uri);
      return uri;
    }
    const { files } = await this.desktop<ChangesMethods["changes.list"]["result"]>("changes.list", {
      workspace: file.workspace,
      scope: { paths: [file.path] },
    });
    const found = files.find((item) => item.tree === file.tree && item.path === file.path);
    return documentUri(file, found?.head ?? NOT_STORED, "after");
  }

  /** Opens a file of desktop as a read-only document, at a line when given. */
  async open(file: HostFile, line?: number): Promise<void> {
    const { l10n } = this.lemon;
    try {
      const at = Math.max(0, (line ?? 1) - 1);
      await vscode.window.showTextDocument(await this.fileUri(file), {
        selection: new vscode.Range(at, 0, at, 0),
        preview: true,
      });
    } catch (error) {
      void notify.info(
        l10n.t(isAway(error) || desktopAway() ? "editor.version.away" : "changes.error.openFile"),
      );
    }
  }

  /** Whether a document shows a sentence of LEMON and not a text of the file. */
  hasNoText(uri: vscode.Uri): boolean {
    return this.sentences.has(uri.toString());
  }

  private sentence(uri: vscode.Uri, key: string, waits = false): string {
    keep(this.sentences, uri.toString(), { uri, waits });
    return this.lemon.l10n.t(key) + "\n";
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const named = parseVersionUri(uri);
    if (!named) return "";
    if (named.version === NOT_STORED) return this.sentence(uri, "editor.version.notStored");
    let text: string | null;
    let unrecorded = false;
    try {
      if (named.version === null) text = await this.textNow(named, uri);
      else {
        const loaded = await this.load(named.workspace, named.version, named.host);
        text = named.side === "after" ? loaded.text : loaded.previous;
        unrecorded = named.side === "before" && loaded.unrecorded === true;
      }
    } catch (error) {
      // A tab VS Code stored says why it is empty and fills in when desktop is back. A document
      // that opens now fails instead, so that the one it would replace stays.
      const away = isAway(error) || (named.host !== LOCAL_HOST && !activeRemote());
      if (!away || !hasTab(uri)) throw error;
      return this.sentence(uri, "editor.version.waiting", true);
    }
    // What an edit started from may be nothing (the edit made the file); its result is a text, or
    // one the host did not store.
    if (text === null && named.side === "after") return this.sentence(uri, "editor.version.noText");
    if (unrecorded) return this.sentence(uri, "editor.version.noBefore");
    this.sentences.delete(uri.toString());
    return text ?? "";
  }

  /** The file as it is now (as `fileUri` just read it); while desktop is away, as read last. */
  private async textNow(file: HostFile, uri: vscode.Uri): Promise<string | null> {
    const key = uri.toString();
    const have = this.files.get(key);
    if (have && Date.now() - have.at < JUST_READ_MS) return have.text;
    try {
      return (await this.readFile(file, key)).text;
    } catch (error) {
      if (have && isAway(error)) return have.text;
      throw error;
    }
  }

  dispose(): void {
    if (active === this) active = null;
    for (const subscription of this.subscriptions) subscription.dispose();
    this.emitter.dispose();
  }
}

/** Whether a tab of this window shows the document, alone or as a side of a diff. */
function hasTab(uri: vscode.Uri): boolean {
  const key = uri.toString();
  return vscode.window.tabGroups.all.some((group) =>
    group.tabs.some(({ input }) => {
      const shown = input as { uri?: unknown; original?: unknown; modified?: unknown } | undefined;
      return [shown?.uri, shown?.original, shown?.modified].some((item) => String(item) === key);
    }),
  );
}

/** Open the diff of one stored version against the one before it. */
export async function openDiff(
  content: VersionContent,
  workspace: string,
  versionId: number,
  label?: string,
  host = LOCAL_HOST,
): Promise<void> {
  const { l10n } = content;
  let loaded: Loaded;
  try {
    loaded = await content.load(workspace, versionId, host);
  } catch (error) {
    if (isAway(error)) {
      void notify.info(l10n.t("editor.version.away"));
      return;
    }
    void notify.error(
      l10n.t("editor.version.failed", {
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return;
  }
  if (loaded.text === null) {
    void notify.info(l10n.t("editor.version.noDiff"));
    return;
  }
  // An empty side would show the whole file as new, and it may have been there.
  if (loaded.unrecorded) {
    void notify.info(l10n.t("editor.version.noBefore"));
    return;
  }
  const { path } = loaded.version;
  const desktop = host !== LOCAL_HOST;
  const tree = desktop ? loaded.version.tree : "";
  const name = path.split("/").pop() ?? path;
  const left = versionUri(workspace, versionId, "before", path, host, tree);
  const right = versionUri(workspace, versionId, "after", path, host, tree);
  const title = l10n.t("editor.version.diffTitle", { name: label ? `${name} (${label})` : name });
  await vscode.commands.executeCommand(
    "vscode.diff",
    left,
    right,
    // A desktop tab names desktop, as its Changes and Revert tabs do (section 15.4).
    desktop ? l10n.t("remote.tabTitle", { title }) : title,
    { preview: true },
  );
}
