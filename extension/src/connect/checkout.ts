// Which files Claude Code reads for a session started in a folder (docs/extension.md section 4.2),
// measured with Claude Code 2.1.355. Connect writes the one that every session of the checkout reads.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { PlanEnv } from "./tools";

export interface ClaudePlaces {
  /**
   * The folder whose `.claude/settings.local.json` a session started in the folder reads and
   * Claude Code itself writes: the top of the checkout, for a linked worktree that of the main one.
   */
  settings: string;
  /** The folder that names the project in `.claude.json`. */
  project: string;
}

/** What of the plan decides the places. */
export type Where = Pick<PlanEnv, "home" | "platform" | "ceiling">;

/** The nearest folder from `start` up that has a `.git`, as Claude Code looks for it. */
function topOf(start: string, ceiling: string | undefined): string | null {
  for (let at = start; at !== ceiling; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
  return null;
}

/** The common Git folder of a linked worktree, or null: a checkout of its own, or a submodule. */
function commonDir(top: string): string | null {
  try {
    const dot = join(top, ".git");
    if (statSync(dot).isDirectory()) return null;
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, "utf8"))?.[1];
    if (!pointer) return null;
    const gitdir = resolve(top, pointer);
    return resolve(gitdir, readFileSync(join(gitdir, "commondir"), "utf8").trim());
  } catch {
    return null;
  }
}

const same = (a: string, b: string): boolean => {
  if (a === b) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

/** Whether the person owns the top, its `.git` and its `.claude`; otherwise its settings are not read. */
function owned(top: string): boolean {
  const me = process.getuid?.();
  if (me === undefined) return true;
  return [top, join(top, ".git"), join(top, ".claude")].every((path) => {
    const stats = statSync(path, { throwIfNoEntry: false });
    return !stats || stats.uid === me;
  });
}

export function claudePlaces(folder: string, { home, platform, ceiling }: Where): ClaudePlaces {
  const alone = { settings: folder, project: folder };
  let real: string;
  try {
    real = realpathSync(folder);
  } catch {
    return alone;
  }
  // First as the folder is spelled, so that a repository opened through a link has one name in every
  // window; a folder that is itself a link is in the checkout it leads to.
  let top: string | null = null;
  for (const start of folder === real ? [real] : [folder, real]) {
    const found = topOf(start, ceiling);
    if (!found) continue;
    const inside = relative(realpathSync(found), real);
    if (inside === ".." || inside.startsWith(".." + sep) || isAbsolute(inside)) continue;
    top = found;
    break;
  }
  if (!top) return { settings: folder, project: real };
  const common = commonDir(top);
  // The worktree of a bare repository has no main checkout: its settings stay where it starts.
  const main = common === null ? top : basename(common) === ".git" ? dirname(common) : null;
  const project = realpathSync(existsSync(main ?? "") ? (main as string) : (common ?? top));
  if (
    platform === "win32" ||
    main === null ||
    !existsSync(main) ||
    same(main, home) ||
    !owned(main)
  )
    return { settings: folder, project };
  return { settings: main, project };
}
