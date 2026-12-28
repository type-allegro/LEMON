// Which file `Open in editor` opens (docs/desktop.md section 10.6): one whose real path is inside the
// project or one of its worktrees. The host knows both and checks the path first.
import { access, constants, realpath } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { t } from "../../ui/l10n/index.ts";
import { HostError } from "../host/client.ts";
import { relativeInside, type Platform } from "../host/paths.ts";
import type { Ask } from "../host/work.ts";

export interface FileWanted {
  project: string;
  /** Relative to the tree, with `/`. */
  path: string;
  /** A worktree as the journal names it, the project's folder itself without it. */
  tree?: string;
}

/** The file on this computer, or a HostError with the host's sentence. */
export async function fileToOpen(ask: Ask, { project, path, tree = "" }: FileWanted) {
  // Unknown projects, other folders, links that lead out and files that are not there end here.
  const found = await ask("journal.file", { workspace: project, path, tree });
  const { projects = [] } = await ask("app.state", {});
  const root = projects.find(({ id }) => id === project)?.root;
  if (root === undefined) throw new HostError("not_found", t("app.open.outside"));
  const folder = resolve(root, found.tree);
  const file = resolve(folder, path);
  // The disk can have changed since the host looked.
  const [realFolder, realFile] = await Promise.all([realpath(folder), realpath(file)]);
  if (!relativeInside(realFolder, realFile, process.platform))
    throw new HostError("invalid", t("app.open.outside"));
  return file;
}

/** What each system starts when it is asked to open it. */
const RUN: Partial<Record<Platform, RegExp>> = {
  win32:
    /^\.(appref-ms|bat|chm|cmd|com|cpl|exe|gadget|hta|inf|jar|js|jse|lnk|msc|msi|msp|pif|ps1|psm1|reg|scf|scr|settingcontent-ms|url|vb|vbe|vbs|ws|wsf|wsh)$/i,
  darwin: /^\.(action|app|command|dmg|jar|mpkg|pkg|scpt|scptd|terminal|tool|workflow)$/i,
  linux: /^\.(appimage|desktop|jar|run)$/i,
};

/**
 * Whether the system would run the file and not show it. Nothing of a project runs because it was
 * looked at: such a file is shown in its folder.
 */
export async function wouldRun(file: string, platform: Platform): Promise<boolean> {
  const ending = extname(file);
  if (RUN[platform]?.test(ending)) return true;
  if (platform === "win32" || ending !== "") return false;
  // macOS runs a program without an ending in a terminal.
  return access(file, constants.X_OK).then(
    () => true,
    () => false,
  );
}
