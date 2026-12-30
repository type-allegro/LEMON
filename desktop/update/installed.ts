// The folder of an installed LEMON, and whether this program stands in it (docs/desktop.md sections
// 18.2 to 18.6).
import { access, constants, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import type { Env } from "../agents/names.ts";
import { valueIn } from "../agents/run.ts";
import type { Platform } from "../host/paths.ts";

/** This program, and what says where an installed one stands. */
export interface Own {
  packaged: boolean;
  /** The program that runs. */
  execPath: string;
  platform: Platform;
  home: string;
  env: Env;
}

/** The list that a package has of itself. A folder without it is not LEMON's. */
export const BUILD_FILE = "lemonade-build.json";

export const isFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isFile(),
    () => false,
  );

/** Whether something may be made in this folder and take another name there. */
export const mayWrite = (folder: string): Promise<boolean> =>
  access(folder, constants.W_OK).then(
    () => true,
    () => false,
  );

/** A folder that a variable names, `other` when it names none. */
export function folderIn({ env, platform }: Own, name: string, other: string): string {
  const named = valueIn(env, name, platform);
  return named && isAbsolute(named) ? named : other;
}

/**
 * Where scripts/package/linux/install.sh and the setup program of Windows put LEMON. Null on macOS,
 * where the person drags it to a folder of their own.
 */
function installedFolder(own: Own): string | null {
  const { platform, home } = own;
  if (platform === "linux") return join(home, ".local", "opt", "lemonade");
  if (platform !== "win32") return null;
  return join(
    folderIn(own, "LOCALAPPDATA", join(home, "AppData", "Local")),
    "Programs",
    "lemonade",
  );
}

/** The installed folder when this program runs from it, else null. */
export async function ownFolder(own: Own): Promise<string | null> {
  const folder = installedFolder(own);
  if (!own.packaged || folder === null || !(await isFile(join(folder, BUILD_FILE)))) return null;
  const [here, there] = await Promise.all([
    realpath(dirname(own.execPath)).catch(() => null),
    realpath(folder),
  ]);
  return here === there ? folder : null;
}
