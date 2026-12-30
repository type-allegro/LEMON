// Removing LEMON from its window (docs/desktop.md section 18.4): what that takes away, for the
// question before it, and the removal. On Linux and Windows the uninstaller of the installed folder
// does it; on macOS there is none, and the app does the same steps itself. No import from Electron.
import { lstat, readdir, realpath, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentState, Removal } from "../../shared/bridge.ts";
import type { Coded } from "../../shared/journal.ts";
import type { Failed } from "../connect/index.ts";
import { shown } from "../connect/state.ts";
import { relativeInside } from "../host/paths.ts";
import { folderIn, isFile, mayWrite, ownFolder, type Own } from "../update/installed.ts";
import { uninstalling, type Start } from "../update/start.ts";
import { coded, refusal } from "../update/words.ts";

export interface RemovingOptions {
  own: Own;
  /** The data folder. */
  root: string;
  /** Looks at the agents. */
  agents: () => Promise<AgentState[]>;
  /** Whether work that was started in the app runs. */
  works: () => Promise<boolean>;
  /** Starts a program that lives on when this one ends. */
  start: (start: Start) => Promise<void>;
  /** Ends LEMON as `Quit` does. */
  quit: () => void;
  mayWrite?: (folder: string) => Promise<boolean>;
  log: (line: string) => void;

  // The steps of macOS.
  /** Takes LEMON out of the settings of every agent, as `--disconnect` does. */
  disconnect: () => Promise<Failed>;
  /** False when the host goes on. */
  stopHost: () => Promise<boolean>;
  trash: (path: string) => Promise<void>;
  /** Says something when the window has nothing behind it any more. */
  tell: (what: Coded) => void;
}

export interface Removing {
  /** What would go. Changes nothing. */
  look(): Promise<Removal>;
  /** Removes LEMON and ends it. `records`: the data folder goes too. */
  remove(records: boolean): Promise<null>;
}

const NOT_INSTALLED = coded(
  "remove.refused.notInstalled",
  "This copy of LEMON is not installed, so there is nothing to remove.",
);
const WORKS = coded(
  "remove.refused.works",
  "Work that was started in LEMON is still running. Remove LEMON when it is over, or stop it first.",
);
const NOT_STARTED = coded(
  "remove.refused.start",
  "The uninstaller could not be started. Nothing was changed.",
);
const CONNECTED = coded(
  "remove.refused.agents",
  "The agents could not be disconnected, so LEMON was not removed. Try again.",
);
const HOST_RUNS = coded(
  "remove.refused.host",
  "LEMON’s background program does not stop, so LEMON was not removed. The agents are disconnected. Close LEMON, open it again and try again.",
);
const leftOver = (lines: readonly string[]) => {
  const left = lines.map((line) => `\n${line}`).join("");
  return coded("remove.left", `LEMON is removed, but this is left:${left}`, { left });
};
/** All of them, for the test that compares them with the texts of the app. */
export const SENTENCES: readonly Coded[] = [
  NOT_INSTALLED,
  WORKS,
  NOT_STARTED,
  CONNECTED,
  HOST_RUNS,
  leftOver(["~/.codex/hooks.json"]),
];

/** The bytes of all files below a folder. A link counts as itself, and what cannot be read as nothing. */
async function sizeOf(folder: string): Promise<number> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  let bytes = 0;
  for (const entry of entries) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) bytes += await sizeOf(path);
    else
      bytes += await lstat(path).then(
        ({ size }) => size,
        () => 0,
      );
  }
  return bytes;
}

/** The installed LEMON this program is: its folder with the uninstaller, or its bundle on macOS. */
type Installed = { folder: string; uninstaller: string } | { bundle: string };

export function createRemoving(options: RemovingOptions): Removing {
  const { own, root, log } = options;
  const { platform, home, env } = own;

  async function installed(): Promise<Installed | null> {
    if (platform === "darwin") {
      // <bundle>/Contents/MacOS/lemonade-app
      const bundle = dirname(dirname(dirname(own.execPath)));
      const mayGo = own.packaged && bundle.endsWith(".app");
      return mayGo && (await (options.mayWrite ?? mayWrite)(dirname(bundle))) ? { bundle } : null;
    }
    const folder = await ownFolder(own);
    if (!folder) return null;
    const uninstaller = join(folder, platform === "win32" ? "uninstall.exe" : "uninstall.sh");
    return (await isFile(uninstaller)) ? { folder, uninstaller } : null;
  }

  /** The entry in the list of apps, as the installer of this system writes it. */
  const entry = () =>
    platform === "win32"
      ? join(
          folderIn(own, "APPDATA", join(home, "AppData", "Roaming")),
          ...["Microsoft", "Windows", "Start Menu", "Programs", "LEMON.lnk"],
        )
      : join(
          folderIn(own, "XDG_DATA_HOME", join(home, ".local", "share")),
          "applications",
          "lemonade.desktop",
        );

  async function programOf(place: Installed): Promise<string[]> {
    if ("bundle" in place) return [shown(place.bundle, home)];
    const isListed = await isFile(entry());
    return [place.folder, ...(isListed ? [entry()] : [])].map((path) => shown(path, home));
  }

  /** The folder is one that LEMON made: nobody loses another one by a wrong `LEMONADE_ROOT`. */
  async function isOurs(): Promise<boolean> {
    const [real, realHome] = await Promise.all([realpath(root), realpath(home)]);
    if (relativeInside(real, realHome, process.platform) !== null) return false;
    return stat(join(real, "app")).then(
      (found) => found.isDirectory(),
      () => false,
    );
  }

  async function removeRecords(): Promise<boolean> {
    try {
      if (!(await isOurs())) return false;
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
      return true;
    } catch (error) {
      log(`The records could not be removed: ${String(error)}`);
      return false;
    }
  }

  /** The steps of the uninstallers. What stays is named, and the rest goes all the same. */
  async function removeHere(bundle: string, records: boolean): Promise<void> {
    const named = await options.disconnect().catch((error: unknown) => {
      log(`The agents could not be disconnected: ${String(error)}`);
      throw refusal("internal", CONNECTED);
    });
    if (!(await options.stopHost())) throw refusal("internal", HOST_RUNS);
    const left = named.map(({ path, reason }) => `${path}: ${reason}`);
    if (records && !(await removeRecords())) left.push(shown(root, home));
    try {
      await options.trash(bundle);
    } catch (error) {
      log(`The app could not be moved to the Trash: ${String(error)}`);
      left.push(shown(bundle, home));
    }
    if (left.length > 0) options.tell(leftOver(left));
  }

  async function begin(records: boolean): Promise<null> {
    const place = await installed();
    if (!place) throw refusal("unsupported", NOT_INSTALLED);
    if (await options.works()) throw refusal("conflict", WORKS);
    if ("bundle" in place) await removeHere(place.bundle, records);
    else {
      const { uninstaller } = place;
      const start = uninstalling({ platform, uninstaller, records, env, home });
      await options.start(start).catch((error: unknown) => {
        log(`The uninstaller could not be started: ${String(error)}`);
        throw refusal("internal", NOT_STARTED);
      });
    }
    options.quit();
    return null;
  }

  let going: Promise<null> | null = null;
  return {
    async look() {
      const [place, agents, bytes] = await Promise.all([
        installed(),
        options.agents(),
        sizeOf(root),
      ]);
      return {
        can: place !== null,
        why: place ? null : NOT_INSTALLED,
        program: place ? await programOf(place) : [],
        agents: agents.filter(({ connected }) => connected !== "no").map(({ agent }) => agent),
        records: { path: shown(root, home), bytes },
      };
    },
    remove(records) {
      // A second press while LEMON ends starts nothing more. One that was refused can be tried again.
      going ??= begin(records).catch((error: unknown) => {
        going = null;
        throw error;
      });
      return going;
    },
  };
}
