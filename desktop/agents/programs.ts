// Where the programs of the agents are (docs/desktop.md section 4.7): on the PATH of the window, on
// that of the login shell, and in the places their installers use.
import { access, constants, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";
import type { Platform } from "../host/paths.ts";
import type { Env } from "./names.ts";
import { valueIn } from "./run.ts";

const flavour = (platform: Platform) => (platform === "win32" ? win32 : posix);

/** The absolute folders of a PATH. A relative one would find a program of the current project. */
export function pathFolders(path: string | undefined, platform: Platform): string[] {
  const { delimiter, isAbsolute } = flavour(platform);
  return (path ?? "")
    .split(delimiter)
    .map((folder) => folder.trim().replace(/^"(.*)"$/, "$1"))
    .filter((folder) => isAbsolute(folder));
}

/** The folders into which installers put the agents, also when no PATH names them. */
export function usualFolders(env: Env, home: string, platform: Platform): string[] {
  const at = (...parts: string[]) => flavour(platform).join(...parts);
  if (platform === "win32") {
    const local = valueIn(env, "LOCALAPPDATA", platform) ?? at(home, "AppData", "Local");
    const roaming = valueIn(env, "APPDATA", platform) ?? at(home, "AppData", "Roaming");
    const programs = valueIn(env, "ProgramFiles", platform) ?? "C:\\Program Files";
    return [
      at(home, ".local", "bin"),
      at(roaming, "npm"),
      at(local, "cursor-agent"),
      at(local, "Programs", "cursor", "resources", "app", "bin"),
      at(programs, "cursor", "resources", "app", "bin"),
      at(local, "Microsoft", "WinGet", "Links"),
      at(local, "Volta", "bin"),
      at(home, ".bun", "bin"),
    ];
  }
  const own = [
    at(home, ".local", "bin"),
    at(home, ".npm-global", "bin"),
    at(home, ".bun", "bin"),
    at(home, ".volta", "bin"),
  ];
  const cursor = at("Applications", "Cursor.app", "Contents", "Resources", "app", "bin");
  if (platform === "darwin")
    return [...own, "/opt/homebrew/bin", "/usr/local/bin", at("/", cursor), at(home, cursor)];
  return [...own, "/usr/local/bin", "/usr/bin", "/home/linuxbrew/.linuxbrew/bin", "/snap/bin"];
}

/** The first program `name` in `folders`. Windows has it as `.exe`, or as `.cmd` from npm. */
export async function findProgram(
  name: string,
  folders: readonly string[],
  platform: Platform,
): Promise<string | null> {
  const endings = platform === "win32" ? [".exe", ".cmd"] : [""];
  for (const folder of new Set(folders))
    for (const ending of endings) {
      const file = flavour(platform).join(folder, name + ending);
      try {
        if (!(await stat(file)).isFile()) continue;
        await access(file, constants.X_OK);
        return file;
      } catch {
        // Not here.
      }
    }
  return null;
}
