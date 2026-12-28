// `<root>/app.json` (docs/desktop.md section 5.6): the program that starts this window again, for the
// hook of a conversation that calls while no window is open. Pure.
import { posix, win32 } from "node:path";
import { compareVersions } from "../host/version.ts";

export interface ThisProgram {
  packaged: boolean;
  /** The program that runs. */
  execPath: string;
  /** The folder of the app: this checkout when it is not packaged. */
  appPath: string;
  platform: NodeJS.Platform;
  /** Chromium was started without its sandbox. */
  noSandbox: boolean;
}

/** A program with its first arguments; the hook adds its own behind them. */
export interface Program {
  program: string;
  args: string[];
}

/**
 * Whether `written`, the text of app.json, names a newer LEMON that is still there. The calls go on to
 * that one, and so do the files of the agents: this window can only say that it is older (14.3).
 */
export function givesWay(
  written: string,
  own: Program & { version: string },
  isThere: (program: string) => boolean,
): boolean {
  let named: Partial<Program & { version: string }>;
  try {
    named = JSON.parse(written) ?? {};
  } catch {
    return false;
  }
  const { program, args, version } = named;
  if (typeof program !== "string" || typeof version !== "string") return false;
  const isOwn = program === own.program && JSON.stringify(args) === JSON.stringify(own.args);
  return !isOwn && compareVersions(version, own.version) > 0 && isThere(program);
}

export function programOf(own: ThisProgram): Program {
  const { packaged, execPath, appPath, platform, noSandbox } = own;
  const { dirname, join } = platform === "win32" ? win32 : posix;
  // The launcher of the package looks at the system itself each time (scripts/package.mjs).
  if (packaged && platform === "linux")
    return { program: join(dirname(execPath), "lemonade-app"), args: [] };
  if (packaged) return { program: execPath, args: [] };
  if (!noSandbox) return { program: execPath, args: [appPath] };
  // The same decision as in the launcher: the host is told that the sandbox is off.
  return {
    program: "/usr/bin/env",
    args: ["LEMONADE_OS_SANDBOX=off", execPath, "--no-sandbox", appPath],
  };
}
