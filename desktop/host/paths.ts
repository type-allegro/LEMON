// The data folder, the names of the programs in it and path helpers (docs/desktop.md section 2.2).
// Pure, except for homedir().
import { homedir } from "node:os";
import * as nodePath from "node:path";

export type Platform = NodeJS.Platform;

export interface RootInput {
  env: Record<string, string | undefined>;
  platform: Platform;
  home: string;
}

function flavour(platform: Platform): nodePath.PlatformPath {
  return platform === "win32" ? nodePath.win32 : nodePath.posix;
}

/**
 * The data folder: `LEMONADE_ROOT`, else the one of the operating system. The host's own rule is
 * host/src/place.rs, and both refuse a relative `LEMONADE_ROOT`.
 */
export function resolveRoot({ env, platform, home }: RootInput): string {
  const p = flavour(platform);
  const named = env.LEMONADE_ROOT?.trim();
  if (named) {
    if (!p.isAbsolute(named)) throw new Error("LEMONADE_ROOT must be an absolute folder path.");
    return p.normalize(named);
  }
  if (platform === "win32") {
    const base = env.LOCALAPPDATA?.trim() || p.join(home, "AppData", "Local");
    return p.join(base, "lemonade");
  }
  if (platform === "darwin") return p.join(home, "Library", "Application Support", "lemonade");
  const xdg = env.XDG_DATA_HOME?.trim();
  const base = xdg && p.isAbsolute(xdg) ? xdg : p.join(home, ".local", "share");
  return p.join(base, "lemonade");
}

export function hostFileName(platform: Platform): string {
  return platform === "win32" ? "lemonade-host.exe" : "lemonade-host";
}

/** A development stand-in written in JavaScript, which runs under Node and cannot be a hook. */
export function isHostScript(path: string): boolean {
  return /\.(m?js)$/i.test(path);
}

/** `<root>/bin/lemonade-host[.exe]`, the path hooks and the window use. Native separators. */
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

/**
 * The user file of Codex hooks: `$CODEX_HOME/hooks.json`, else `<home>/.codex/hooks.json`. Every
 * argument defaults to this process, so that tests point them at temporary folders.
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

/** The user file of Cursor hooks: `<home>/.cursor/hooks.json`. */
export function cursorHooksFile(
  home: string = homedir(),
  platform: Platform = process.platform,
): string {
  return flavour(platform).join(home, ".cursor", "hooks.json");
}
