// `<root>/app/settings.json` (docs/desktop.md section 2.2): read at the start, written at each change.
import type { AppSettings } from "../../shared/bridge.ts";
import { isHeld } from "../files.ts";
import { savedWith, settingsFrom } from "./settings.ts";
import { readJson, writeJson } from "./write.ts";

export class SettingsStore {
  private readonly file: string;
  private readonly log: (line: string) => void;
  private saved: unknown = null;
  private settings: AppSettings = settingsFrom(null);
  /** What was changed since the start. */
  private changed: Partial<AppSettings> = {};
  /** Whether another program held the file all the time: what it says is not known. */
  private isUnread = false;

  constructor(file: string, log: (line: string) => void) {
    this.file = file;
    this.log = log;
    this.read();
  }

  private read(): void {
    this.isUnread = false;
    try {
      this.saved = readJson(this.file);
    } catch (error) {
      this.isUnread = isHeld(error);
      // The first start has none. A broken one is as good as none.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.log(`The settings could not be read: ${String(error)}`);
    }
    this.settings = { ...settingsFrom(this.saved), ...this.changed };
  }

  get current(): AppSettings {
    return this.settings;
  }

  /** Changes the settings and keeps them. What cannot be written holds until the window closes. */
  change(change: Partial<AppSettings>): AppSettings {
    this.changed = { ...this.changed, ...change };
    this.settings = { ...this.settings, ...change };
    if (this.isUnread) this.read();
    // Nobody writes over settings that nobody could read.
    if (this.isUnread) return this.settings;
    try {
      const next = savedWith(this.saved, this.settings);
      writeJson(this.file, next);
      this.saved = next;
    } catch (error) {
      this.log(`The settings could not be written: ${String(error)}`);
    }
    return this.settings;
  }
}
