// The programs that go on when LEMON has ended: the one that installs a package and starts LEMON
// again, and the one that removes LEMON (docs/desktop.md sections 18.4 and 18.6). A path is an
// argument or a variable of its own and never a part of a line that a shell reads.
import { win32 } from "node:path";
import type { Env } from "../agents/names.ts";
import { envWith, valueIn } from "../agents/run.ts";
import { startHidden } from "../background.ts";
import type { Platform } from "../host/paths.ts";
import { UPDATED } from "../life/arguments.ts";

export interface Start {
  program: string;
  args: string[];
  env: Env;
  /** A folder that nobody replaces or removes. */
  cwd: string;
  /** Windows: the arguments are for `cmd.exe`, which reads quotation marks in its own way. */
  verbatim?: boolean;
}

export interface Installing {
  platform: Platform;
  /** `install.sh` of the unpacked package, or the setup program. */
  installer: string;
  /** What starts the installed LEMON. */
  program: string;
  env: Env;
  home: string;
}

/**
 * Runs the installer to its end, then starts LEMON, whatever the installer said: when it failed, the
 * version that was there still is.
 */
export function installing({ platform, installer, program, env, home }: Installing): Start {
  if (platform !== "win32")
    return {
      program: "/bin/sh",
      args: ["-c", `sh "$1"; exec "$2" ${UPDATED}`, "lemonade-update", installer, program],
      env,
      cwd: home,
    };
  // `start /wait` waits also for a program with windows, which the setup program is.
  const install = 'start "" /wait "!LEMONADE_SETUP!" --quiet';
  const open = `start "" "!LEMONADE_PROGRAM!" ${UPDATED}`;
  return {
    program: win32.join(
      valueIn(env, "SystemRoot", platform) ?? "C:\\Windows",
      "System32",
      "cmd.exe",
    ),
    args: ["/v:on", "/d", "/s", "/c", `"${install} & ${open}"`],
    env: envWith(
      env,
      {
        LEMONADE_SETUP: installer,
        LEMONADE_PROGRAM: program,
        // With these from the terminal of an editor no window appears.
        ELECTRON_RUN_AS_NODE: undefined,
        NODE_OPTIONS: undefined,
      },
      platform,
    ),
    cwd: home,
    verbatim: true,
  };
}

export interface Uninstalling {
  platform: Platform;
  /** `uninstall.sh` or `uninstall.exe` of the installed folder. */
  uninstaller: string;
  /** Removes the data folder too. */
  records: boolean;
  env: Env;
  home: string;
}

export function uninstalling(options: Uninstalling): Start {
  const { platform, uninstaller, records, env, home } = options;
  const data = records ? ["--with-data"] : [];
  return platform === "win32"
    ? { program: uninstaller, args: ["--quiet", ...data], env, cwd: home }
    : { program: "/bin/sh", args: [uninstaller, ...data], env, cwd: home };
}

/** Starts it. Resolves when it runs, and rejects when it does not. */
export function startAlone({ program, args, env, cwd, verbatim = false }: Start): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = startHidden(program, args, {
      env,
      cwd,
      stdio: "ignore",
      // Windows ends the others with this program.
      detached: true,
      windowsVerbatimArguments: verbatim,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
