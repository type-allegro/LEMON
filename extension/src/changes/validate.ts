// Validation and workspace helpers for webview messages of Changes, Impact and Revert
// (docs/extension.md section 23.3).
import { isAbsolute, resolve } from "node:path";
import * as vscode from "vscode";
import { activeVersions } from "../diff";
import type { L10n } from "../l10n";
import { notify } from "../notify";
import { relativeInside, topOf } from "../paths";
import { REMOTE_HOST } from "../remote";
import type { LemonService } from "../service";
import { MAX_REVERT_FILES, type ChangeScope, type RevertTarget } from "../shared/changes";
import { MESSAGE_LIMITS } from "../shared/messages";

const CHECK_FILTERS = new Set(["", "any", "passed", "failed", "notChecked"]);
const IMPACT_LEVELS = new Set(["symbol", "file", "module"]);
const DECIDE_ACTIONS = new Set(["create", "confirm", "replace", "retire"]);

export const isNonNegInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0;

export const isStr = (v: unknown, max: number = MESSAGE_LIMITS.path): v is string =>
  typeof v === "string" && v.length <= max;

export const isNonEmptyStr = (v: unknown, max: number = MESSAGE_LIMITS.path): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;

/** Validates a ChangeScope from an untrusted webview message. */
export function parseScope(raw: unknown): ChangeScope | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length === 1 && "episode" in o && isNonNegInt(o.episode)) {
    return { episode: o.episode };
  }
  if (keys.length === 1 && "session" in o && isNonNegInt(o.session)) {
    return { session: o.session };
  }
  if (keys.length === 1 && "run" in o && isNonEmptyStr(o.run, 200)) {
    return { run: o.run };
  }
  if ("since" in o && isNonNegInt(o.since)) {
    if (o.until !== undefined && !isNonNegInt(o.until)) return null;
    if (keys.some((k) => k !== "since" && k !== "until")) return null;
    return o.until === undefined ? { since: o.since } : { since: o.since, until: o.until };
  }
  if (
    keys.length === 1 &&
    "paths" in o &&
    Array.isArray(o.paths) &&
    o.paths.length > 0 &&
    o.paths.length <= 200 &&
    o.paths.every((p) => isNonEmptyStr(p))
  ) {
    return { paths: o.paths as string[] };
  }
  if (keys.length === 1 && "node" in o && isNonEmptyStr(o.node, 500)) {
    return { node: o.node };
  }
  return null;
}

/**
 * Copies the scope of a file target (section 13.5) into `out`; false when it names none or not a
 * scope. What Changes shows of several sessions comes as `scope`, with the list's filter `who`.
 */
function takeScope(
  o: Record<string, unknown>,
  out: Extract<RevertTarget, { kind: "file" | "files" | "hunks" }>,
): boolean {
  if (isNonNegInt(o.episode)) out.episode = o.episode;
  if (isNonNegInt(o.session)) out.session = o.session;
  if (isNonEmptyStr(o.run, 200)) out.run = o.run;
  if (o.scope !== undefined) {
    const scope = parseScope(o.scope);
    if (!scope || "episode" in scope || "session" in scope || "run" in scope) return false;
    out.scope = scope;
  }
  if (o.who !== undefined) {
    if (!out.scope || !isNonEmptyStr(o.who, 100)) return false;
    out.who = o.who;
  }
  return (out.episode ?? out.session ?? out.run ?? out.scope) !== undefined;
}

/** Validates a RevertTarget from an untrusted webview message. */
export function parseRevertTarget(raw: unknown): RevertTarget | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  switch (o.kind) {
    case "edit":
      return isNonNegInt(o.event) ? { kind: "edit", event: o.event } : null;
    case "episode":
      return isNonNegInt(o.episode) ? { kind: "episode", episode: o.episode } : null;
    case "session":
      return isNonNegInt(o.session) ? { kind: "session", session: o.session } : null;
    case "run":
      return isNonEmptyStr(o.run, 200) ? { kind: "run", run: o.run } : null;
    case "file":
    case "hunks": {
      if (!isNonEmptyStr(o.path) || !isStr(o.tree)) return null;
      const out: Extract<RevertTarget, { kind: "file" | "hunks" }> = {
        kind: o.kind,
        path: o.path,
        tree: o.tree,
      };
      return takeScope(o, out) ? out : null;
    }
    case "files": {
      // `paths` of one `tree`, or `files` that each name their own (section 13.5).
      const some = (list: unknown): list is unknown[] =>
        Array.isArray(list) && list.length > 0 && list.length <= MAX_REVERT_FILES;
      let out: Extract<RevertTarget, { kind: "files" }>;
      if (o.files !== undefined) {
        if (!some(o.files) || o.paths !== undefined || o.tree !== undefined) return null;
        const files = o.files.flatMap((f) => {
          const { path, tree } = (f ?? {}) as Record<string, unknown>;
          return isNonEmptyStr(path) && isStr(tree) ? [{ path, tree }] : [];
        });
        if (files.length !== o.files.length) return null;
        out = { kind: "files", files };
      } else {
        if (!some(o.paths) || !o.paths.every((p) => isNonEmptyStr(p)) || !isStr(o.tree)) {
          return null;
        }
        out = { kind: "files", paths: o.paths as string[], tree: o.tree };
      }
      return takeScope(o, out) ? out : null;
    }
    default:
      return null;
  }
}

export function isValidCheckFilter(value: unknown): value is string {
  return typeof value === "string" && CHECK_FILTERS.has(value);
}

export function isValidImpactLevel(value: unknown): value is "symbol" | "file" | "module" {
  return typeof value === "string" && IMPACT_LEVELS.has(value);
}

export function isValidDecideAction(
  value: unknown,
): value is "create" | "confirm" | "replace" | "retire" {
  return typeof value === "string" && DECIDE_ACTIONS.has(value);
}

/**
 * Resolves a path inside a known workspace, refusing anything outside it. `trees` are the checkouts
 * the host listed files of: a worktree beside the repository is outside its folder.
 */
export function resolveInsideWorkspace(
  service: LemonService,
  workspace: string,
  tree: string,
  relPath: string,
  trees: readonly string[] = [],
): string | null {
  if (!isNonEmptyStr(relPath) || !isStr(tree)) return null;
  const state = service.stateByWorkspace(workspace);
  const root = state?.workspace?.root ?? state?.folder.path;
  if (!state || !root) return null;
  const full = isAbsolute(relPath) ? relPath : resolve(root, tree, relPath);
  const inside =
    relativeInside(root, full, process.platform) !== null ||
    (trees.includes(tree) &&
      relativeInside(resolve(root, tree), full, process.platform) !== null) ||
    service.stateList().some((s) => relativeInside(topOf(s), full, process.platform) !== null);
  return inside ? full : null;
}

/**
 * Opens a file inside the workspace, showing a localized message on failure. A file of desktop is
 * not on this computer: it opens as a read-only document read over the link (section 6.8), and
 * desktop's host refuses a path outside its workspace.
 */
export async function openWorkspaceFile(
  service: LemonService,
  l10n: L10n,
  workspace: string,
  tree: string,
  relPath: string,
  line?: number,
  host?: string,
  trees?: readonly string[],
): Promise<void> {
  if (host === REMOTE_HOST) {
    if (!isNonEmptyStr(relPath) || !isStr(tree)) return;
    await activeVersions()?.open({ host, workspace, tree, path: relPath }, line);
    return;
  }
  const full = resolveInsideWorkspace(service, workspace, tree, relPath, trees);
  if (!full) {
    service.log.line("Refused to open a path outside the workspace.");
    return;
  }
  try {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(full));
    const at = Math.max(0, (line ?? 1) - 1);
    const range = new vscode.Range(at, 0, at, 0);
    await vscode.window.showTextDocument(doc, { selection: range, preview: true });
  } catch {
    void notify.info(l10n.t("changes.error.openFile"));
  }
}

/** Calls any JSON-RPC method on the host client, throwing a clear error when disconnected. */
export async function hostRpc<R>(
  service: LemonService,
  l10n: L10n,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<R> {
  const client = service.client;
  if (!client) throw new Error(l10n.t("changes.error.noHost"));
  return (await client.call(method, params, timeoutMs)) as R;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
