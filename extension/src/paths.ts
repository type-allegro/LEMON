// Root, binary names and path helpers (docs/extension.md section 3). No vscode import: pure and testable.
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import * as nodePath from "node:path";

export type Platform = NodeJS.Platform;

export interface RootInput {
  /** The setting `lemon.root`. */
  setting?: string | undefined;
  env: Record<string, string | undefined>;
  platform: Platform;
  home: string;
}

function flavour(platform: Platform): nodePath.PlatformPath {
  return platform === "win32" ? nodePath.win32 : nodePath.posix;
}

/** `lemon.root`, else `LEMON_ROOT`, else the default folder of the operating system. */
export function resolveRoot(input: RootInput): string {
  const { env, platform, home } = input;
  const p = flavour(platform);
  const setting = input.setting?.trim();
  if (setting) return setting;
  const fromEnv = env.LEMON_ROOT?.trim();
  if (fromEnv) return fromEnv;
  if (platform === "win32") {
    const base = env.LOCALAPPDATA?.trim() || p.join(home, "AppData", "Local");
    return p.join(base, "lemon-vscode");
  }
  if (platform === "darwin") return p.join(home, "Library", "Application Support", "lemon-vscode");
  const xdg = env.XDG_DATA_HOME?.trim();
  const base = xdg && p.isAbsolute(xdg) ? xdg : p.join(home, ".local", "share");
  return p.join(base, "lemon-vscode");
}

export function hostFileName(platform: Platform): string {
  return platform === "win32" ? "lemon-host.exe" : "lemon-host";
}

/** A development stand-in written in JavaScript, which runs under Node and cannot be a hook. */
export function isHostScript(path: string): boolean {
  return /\.(m?js)$/i.test(path);
}

/** What Connect tells the output channel when `lemon.hostPath` names a script, else null. */
export function hookWarning(hostPath: string): string | null {
  return isHostScript(hostPath.trim())
    ? `lemon.hostPath names a script (${hostPath.trim()}). Claude Code hooks need a native lemon-host binary in <root>/bin, so the hooks written now will not record anything until a native binary is installed.`
    : null;
}

/** The folder name of the bundled binary under `extension/bin`, or null on an unsupported system. */
export function bundledTarget(platform: Platform, arch: string): string | null {
  if (platform === "linux" && arch === "x64") return "linux-x64";
  if (platform === "win32" && arch === "x64") return "win32-x64";
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  if (platform === "darwin" && arch === "x64") return "darwin-x64";
  return null;
}

/** `<root>/bin/lemon-host[.exe]`, the stable path hooks and the client use. Native separators. */
export function installedBinary(root: string, platform: Platform): string {
  return nodePath.join(root, "bin", hostFileName(platform));
}

export function toForward(path: string): string {
  return path.replace(/\\/g, "/");
}

/** `file` relative to `base` with `/` separators, or null when it is outside `base`. */
export function relativeInside(base: string, file: string, platform: Platform): string | null {
  const p = flavour(platform);
  const rel = p.relative(base, file);
  if (rel === "") return "";
  if (rel === ".." || rel.startsWith(".." + p.sep) || p.isAbsolute(rel)) return null;
  return toForward(rel);
}

/** Where the folder a window opened is in its repository (docs/extension.md section 12.5). */
export interface Checkout {
  /** The top of the checkout: the folder that every path of the host in `tree` starts from. */
  top: string;
  /** The tree of the checkout, as the journal names it: "" for the main checkout. */
  tree: string;
  /** The opened folder inside the checkout, with `/`: "" when the checkout itself is open. */
  inside: string;
}

/**
 * The checkout of an opened folder, from what `journal.open` answered for it. The host names real
 * paths; `top` keeps the spelling of the opened folder when that folder is spelled from it (a
 * repository opened through a link). A host that names no tree is older than the field: the folder
 * is a checkout when it holds `.git`, and otherwise in the main one.
 */
export function checkoutOf(
  opened: { root: string; tree?: string },
  folder: string,
  platform: Platform,
  disk: { real(path: string): string; holdsGit(path: string): boolean } = {
    real: (path) => {
      try {
        return realpathSync.native(path);
      } catch {
        return path;
      }
    },
    holdsGit: (path) => existsSync(nodePath.join(path, ".git")),
  },
): Checkout {
  const p = flavour(platform);
  const tree = opened.tree ?? (disk.holdsGit(folder) ? treeOf(opened.root, folder, platform) : "");
  const top = p.resolve(opened.root, tree);
  const inside = relativeInside(top, disk.real(folder), platform) ?? "";
  if (inside === "") return { top: folder, tree, inside };
  const above = p.resolve(folder, ...inside.split("/").map(() => ".."));
  const spelled = relativeInside(top, disk.real(above), platform) === "";
  return { top: spelled ? above : top, tree, inside };
}

/** The parts of a window's folder that its paths need; `checkout` is known once the host answered. */
export interface OpenedFolder {
  folder: { path: string };
  workspace?: { root: string } | null;
  checkout?: Checkout | null;
}

/** The top of the checkout the window is in, where its paths start and its tests run. */
export function topOf(state: OpenedFolder): string {
  return state.checkout?.top ?? state.folder.path;
}

/** The folder that a tree of the host is relative to: the root of the workspace. */
export function rootOf(state: OpenedFolder): string {
  return (state.checkout?.tree && state.workspace?.root) || topOf(state);
}

/** `file` as the host names it in the window's tree, or null when it is not in that checkout. */
export function hostPath(state: OpenedFolder, file: string, platform: Platform): string | null {
  const rel = relativeInside(state.folder.path, file, platform);
  if (rel === null) return relativeInside(topOf(state), file, platform);
  const inside = state.checkout?.inside;
  return inside ? (rel ? `${inside}/${rel}` : inside) : rel;
}

/** Path of `folder` relative to a workspace root, with `/`: the tree of every file in the folder. */
export function treeOf(workspaceRoot: string, folder: string, platform: Platform): string {
  const p = flavour(platform);
  return toForward(p.relative(workspaceRoot, folder));
}

/**
 * The user file of Codex hooks (docs/extension.md section 5.5): `$CODEX_HOME/hooks.json`, else
 * `<home>/.codex/hooks.json`. Every argument defaults to this process, so that tests point them
 * at temporary folders. This is the only place that decides where the file is.
 */
export function codexHooksFile(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
  platform: Platform = process.platform,
): string {
  const p = flavour(platform);
  const custom = env.CODEX_HOME?.trim();
  const folder = custom ? p.resolve(custom) : p.join(home, ".codex");
  return p.join(folder, "hooks.json");
}

/** The user file of Cursor hooks (section 5.6): `<home>/.cursor/hooks.json`. */
export function cursorHooksFile(
  home: string = homedir(),
  platform: Platform = process.platform,
): string {
  return flavour(platform).join(home, ".cursor", "hooks.json");
}
