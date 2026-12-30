// The entry that starts LEMON when the person signs in (`Stay reachable`, docs/desktop.md section
// 10.9): on Linux a file in the autostart folder of the desktop, on Windows and macOS the system's own
// list, which Electron writes. No import from Electron: its part is given.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Coded } from "../../shared/journal.ts";
import { valueIn } from "../agents/run.ts";
import { REACHABLE } from "../life/arguments.ts";
import { folderIn, mayWrite, ownFolder, type Own } from "../update/installed.ts";
import { coded, refusal } from "../update/words.ts";
import { INSTALLED } from "../window/toast.ts";

/** What Electron's `app` has for the list of Windows and of macOS. */
export interface SystemList {
  /** `launchItems` is of Windows: each entry, also one that is disabled there. */
  getLoginItemSettings(): {
    openAtLogin: boolean;
    launchItems?: readonly { name: string; path: string; args: readonly string[] }[];
  };
  setLoginItemSettings(settings: {
    openAtLogin: boolean;
    path?: string;
    args?: string[];
    name?: string;
  }): void;
}

export interface SignInOptions {
  own: Own;
  /** What starts the installed LEMON (`programOf`). */
  program: string;
  list: SystemList;
  log: (line: string) => void;
}

const NOT_INSTALLED = coded(
  "reachable.refused.notInstalled",
  "This copy of LEMON is not installed, so it cannot start when you sign in.",
);
const OTHER_FOLDER = coded(
  "reachable.refused.folder",
  "LEMON was started with a data folder of its own, so it cannot start when you sign in.",
);
const NOT_CHANGED = coded(
  "reachable.refused.entry",
  "The entry that starts LEMON when you sign in could not be changed. Nothing was changed.",
);
/** All of them, for the test that compares them with the texts of the app. */
export const SENTENCES: readonly Coded[] = [NOT_INSTALLED, OTHER_FOLDER, NOT_CHANGED];

/**
 * The file for the autostart folder, as the installer writes the one for the list of apps
 * (scripts/package/linux/install.sh). In the key Exec a backslash goes before \ " ` and $, the file has
 * escapes of its own, so every backslash is written twice, and % is a mark there and stands for itself
 * when it is doubled.
 */
export function entryFor(program: string): string {
  const path = program.replace(/\\/g, "\\\\\\\\").replace(/["`$]/g, "\\\\$&").replace(/%/g, "%%");
  // GNOME looks for the program before it reads %% as %, so env starts a program with this mark.
  const before = program.includes("%") ? "env " : "";
  return `[Desktop Entry]
Type=Application
Name=LEMON
Comment=Keeps this computer reachable for the ones paired with it
Comment[ko]=페어링한 컴퓨터가 이 컴퓨터에 연결할 수 있게 유지
Exec=${before}"${path}" ${REACHABLE}
Icon=lemonade
Terminal=false
`;
}

export class SignIn {
  private readonly options: SignInOptions;

  constructor(options: SignInOptions) {
    this.options = options;
  }

  /** Writes the entry or takes it away. Refuses with a sentence when it cannot. */
  async set(on: boolean): Promise<void> {
    const why = await this.why();
    // Where no entry can be there is none to take away.
    if (why && !on) return;
    if (why) throw refusal("unsupported", why);
    try {
      await this.write(on);
    } catch (error) {
      this.sayFailed(error);
      throw refusal("internal", NOT_CHANGED);
    }
  }

  /** At each start: the entry is as the setting says, whoever changed it meanwhile. Never rejects. */
  async agree(on: boolean): Promise<void> {
    try {
      const why = await this.why();
      if (why && on) this.options.log(why.text);
      // To write it again would enable the one that the person disabled in the Task Manager.
      if (!why && !(on && this.isListed())) await this.write(on);
    } catch (error) {
      this.sayFailed(error);
    }
  }

  private sayFailed(error: unknown): void {
    this.options.log(`The entry at sign-in could not be changed: ${String(error)}`);
  }

  /** Why this LEMON writes no entry, and leaves alone the one of another LEMON. */
  private async why(): Promise<Coded | null> {
    const { own } = this.options;
    if (!(await this.isInstalled())) return NOT_INSTALLED;
    // The system starts LEMON without the variable, and that LEMON has other settings (section 2.2).
    return valueIn(own.env, "LEMONADE_ROOT", own.platform)?.trim() ? OTHER_FOLDER : null;
  }

  private async isInstalled(): Promise<boolean> {
    const { own } = this.options;
    if (own.platform !== "darwin") return (await ownFolder(own)) !== null;
    // <bundle>/Contents/MacOS/lemonade-app, and not on a disk image.
    const bundle = dirname(dirname(dirname(own.execPath)));
    return own.packaged && bundle.endsWith(".app") && mayWrite(dirname(bundle));
  }

  /** Whether the list of Windows has the entry as it is written here, enabled or not. */
  private isListed(): boolean {
    const { own, program, list } = this.options;
    if (own.platform !== "win32") return false;
    return (list.getLoginItemSettings().launchItems ?? []).some(
      ({ name, path, args }) =>
        name === INSTALLED.id &&
        path.toLowerCase() === program.toLowerCase() &&
        args.length === 1 &&
        args[0] === REACHABLE,
    );
  }

  private async write(on: boolean): Promise<void> {
    const { own, program, list } = this.options;
    if (own.platform === "win32")
      // Under the name that Windows knows the window by.
      list.setLoginItemSettings({
        openAtLogin: on,
        path: program,
        args: [REACHABLE],
        name: INSTALLED.id,
      });
    else if (own.platform === "darwin") {
      // macOS starts the app without words of ours, and tells the app that it did.
      if (list.getLoginItemSettings().openAtLogin !== on)
        list.setLoginItemSettings({ openAtLogin: on });
    } else await this.writeFile(on ? entryFor(program) : null);
  }

  private async writeFile(text: string | null): Promise<void> {
    const { own } = this.options;
    const config = folderIn(own, "XDG_CONFIG_HOME", join(own.home, ".config"));
    const file = join(config, "autostart", "lemonade.desktop");
    if (text === null) return rm(file, { force: true });
    if ((await readFile(file, "utf8").catch(() => null)) === text) return;
    await mkdir(dirname(file), { recursive: true });
    const staged = `${file}.${process.pid}.tmp`;
    try {
      await writeFile(staged, text);
      await rename(staged, file);
    } catch (error) {
      await rm(staged, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
