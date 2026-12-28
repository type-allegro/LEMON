// The settings folders of an agent (docs/desktop.md section 4.2): the default one, and those the
// variables of the window, the login shell, a running agent or a called conversation name.
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Tool } from "../../shared/journal.ts";

export interface Folder {
  path: string;
  /** The default folder: Claude Code keeps its `.claude.json` beside it, in the home folder. */
  standard: boolean;
  /** A variable names it: Claude Code keeps its `.claude.json` in it. */
  named: boolean;
}

const NAMES: Readonly<Record<Tool, string>> = {
  "claude-code": ".claude",
  codex: ".codex",
  cursor: ".cursor",
};

export const standardFolder = (tool: Tool, home: string): Folder => ({
  path: join(home, NAMES[tool]),
  standard: true,
  named: false,
});

const namedFolder = (path: string): Folder => ({ path, standard: false, named: true });

/** The folder's real path, or null when it is not there. */
async function real(path: string): Promise<string | null> {
  try {
    return (await stat(path)).isDirectory() ? await realpath(path) : null;
  } catch {
    return null;
  }
}

/** The folders of `all` that exist, each once by its real path, in the order they come in. */
export async function existing(all: readonly Folder[]): Promise<Folder[]> {
  const paths = await Promise.all(all.map(({ path }) => real(path)));
  const found = new Map<string, Folder>();
  all.forEach((folder, i) => {
    const path = paths[i];
    if (!path) return;
    const same = found.get(path);
    if (!same) found.set(path, { ...folder });
    else {
      same.standard ||= folder.standard;
      same.named ||= folder.named;
    }
  });
  return [...found.values()];
}

/** The default folder and the ones `values` name. A relative path would depend on a project. */
export const candidates = (
  tool: Tool,
  home: string,
  values: readonly (string | undefined)[],
): Folder[] => [
  standardFolder(tool, home),
  ...values.flatMap((value) => {
    const path = value?.trim();
    return path && isAbsolute(path) ? [namedFolder(resolve(path))] : [];
  }),
];

/** The settings folder a file of Connect belongs to: a record knows only the file. */
export function folderOfFile(tool: Tool, file: string, home: string): Folder {
  const standard = standardFolder(tool, home);
  const folder = basename(file) === "SKILL.md" ? dirname(dirname(dirname(file))) : dirname(file);
  if (folder === standard.path || (basename(file) === ".claude.json" && folder === home))
    return standard;
  return namedFolder(folder);
}
