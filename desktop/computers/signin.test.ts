// The entry at sign-in (docs/desktop.md section 10.9). Its folders are folders of the test, and the
// list of Windows and of macOS is an object of the test: nothing of this computer is touched.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tc } from "../../ui/l10n/index.ts";
import type { HostError } from "../host/client.ts";
import type { Own } from "../update/installed.ts";
import { SENTENCES, SignIn, entryFor, type SystemList } from "./signin.ts";

let box = "";
beforeEach(() => (box = mkdtempSync(join(tmpdir(), "lemonade signin "))));
afterEach(() => rmSync(box, { recursive: true, force: true }));

type System = "linux" | "win32" | "darwin";
type Item = { name: string; path: string; args: string[]; isEnabled: boolean };

/** As Electron does it: Windows enables what is written, and macOS knows only the app itself. */
class List implements SystemList {
  items: Item[] = [];
  isOpen = false;
  writes = 0;
  isBroken = false;
  private readonly system: System;
  constructor(system: System) {
    this.system = system;
  }
  getLoginItemSettings() {
    if (this.isBroken) throw new Error("The list is locked.");
    return {
      openAtLogin: this.isOpen,
      ...(this.system === "win32" && { launchItems: this.items }),
    };
  }
  setLoginItemSettings(wanted: {
    openAtLogin: boolean;
    path?: string;
    args?: string[];
    name?: string;
  }) {
    if (this.isBroken) throw new Error("The list is locked.");
    this.writes += 1;
    this.isOpen = wanted.openAtLogin;
    if (this.system !== "win32") return;
    const { name = "", path = "", args = [], openAtLogin } = wanted;
    this.items = this.items.filter((item) => item.name !== name);
    if (openAtLogin) this.items.push({ name, path, args, isEnabled: true });
  }
}

const FOLDERS = {
  linux: [".local", "opt", "lemonade"],
  win32: ["Local", "Programs", "lemonade"],
  darwin: ["Applications", "LEMON.app", "Contents", "MacOS"],
};

function rig(system: System, { packaged = true, env = {} as Record<string, string> } = {}) {
  const folder = join(box, ...FOLDERS[system]);
  mkdirSync(folder, { recursive: true });
  if (system !== "darwin") writeFileSync(join(folder, "lemonade-build.json"), "{}");
  const own: Own = {
    packaged,
    execPath: join(folder, system === "win32" ? "lemonade-app.exe" : "lemonade-app"),
    platform: system,
    home: box,
    env: { LOCALAPPDATA: join(box, "Local"), ...env },
  };
  const list = new List(system);
  const logged: string[] = [];
  const program = own.execPath;
  const signIn = new SignIn({ own, program, list, log: (line) => logged.push(line) });
  return { signIn, list, logged, program };
}
const refusedBy = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: HostError) => ({ kind: error.kind, code: error.code }),
  );

describe("on Linux", () => {
  const file = () => join(box, ".config", "autostart", "lemonade.desktop");

  it("is a file of the autostart folder, written and removed", async () => {
    const { signIn, program } = rig("linux");
    await signIn.set(true);
    expect(readFileSync(file(), "utf8")).toBe(entryFor(program));
    expect(readdirSync(join(box, ".config", "autostart"))).toEqual(["lemonade.desktop"]);
    await signIn.set(false);
    expect(existsSync(file())).toBe(false);
    await signIn.set(false);
  });

  it("stands where XDG_CONFIG_HOME says", async () => {
    const config = join(box, "config");
    const { signIn } = rig("linux", { env: { XDG_CONFIG_HOME: config } });
    await signIn.set(true);
    expect(existsSync(join(config, "autostart", "lemonade.desktop"))).toBe(true);
    expect(existsSync(file())).toBe(false);
  });

  it("is as the setting says after each start", async () => {
    const { signIn, program, logged } = rig("linux");
    await signIn.agree(true);
    expect(existsSync(file())).toBe(true);
    // Somebody removed it, or an older LEMON wrote another one.
    rmSync(file());
    await signIn.agree(true);
    writeFileSync(file(), "[Desktop Entry]\nExec=/old --reachable\n");
    await signIn.agree(true);
    expect(readFileSync(file(), "utf8")).toBe(entryFor(program));
    await signIn.agree(false);
    expect(existsSync(file())).toBe(false);
    expect(logged).toEqual([]);
  });

  it("starts the program without a window, whatever its folder is called", () => {
    const exec = (program: string) => /^Exec=(.*)$/m.exec(entryFor(program))![1];
    expect(exec("/home/a b/lemonade-app")).toBe('"/home/a b/lemonade-app" --reachable');
    // As scripts/package/linux/install.sh writes these marks.
    expect(exec('/h/a"b`c$d\\e/app')).toBe('"/h/a\\\\"b\\\\`c\\\\$d\\\\\\\\e/app" --reachable');
    expect(exec("/h/100%/app")).toBe('env "/h/100%%/app" --reachable');
    expect(entryFor("/x")).toMatch(/^\[Desktop Entry\]\nType=Application\nName=LEMON\n/);
  });

  it("refuses in a sentence when the file cannot be written, and leaves nothing behind", async () => {
    const { signIn, logged } = rig("linux");
    // A file stands in the place of the folder.
    writeFileSync(join(box, ".config"), "");
    expect(await refusedBy(signIn.set(true))).toEqual({
      kind: "internal",
      code: "reachable.refused.entry",
    });
    expect(logged).toHaveLength(1);
    await signIn.agree(true);
  });
});

describe("on Windows", () => {
  it("is an entry of the system's list, written and removed", async () => {
    const { signIn, list, program } = rig("win32");
    await signIn.set(true);
    expect(list.items).toEqual([
      { name: "lemonade", path: program, args: ["--reachable"], isEnabled: true },
    ]);
    await signIn.set(false);
    expect(list.items).toEqual([]);
  });

  it("is written again when it is gone or another one, and stays disabled where it was", async () => {
    const { signIn, list, program } = rig("win32");
    await signIn.agree(true);
    expect(list.writes).toBe(1);
    list.items[0]!.isEnabled = false;
    await signIn.agree(true);
    expect(list.items[0]!.isEnabled).toBe(false);
    list.items[0]!.path = "C:\\old\\lemonade-app.exe";
    await signIn.agree(true);
    expect(list.items).toMatchObject([{ path: program }]);
    list.items = [];
    await signIn.agree(true);
    expect(list.items).toHaveLength(1);
    // The person switches it on again.
    list.items[0]!.isEnabled = false;
    await signIn.set(true);
    expect(list.items[0]!.isEnabled).toBe(true);
    await signIn.agree(false);
    expect(list.items).toEqual([]);
  });

  it("refuses in a sentence when the list refuses", async () => {
    const { signIn, list, logged } = rig("win32");
    list.isBroken = true;
    expect(await refusedBy(signIn.set(true))).toMatchObject({ code: "reachable.refused.entry" });
    // A start goes on without it.
    expect(await refusedBy(signIn.agree(true))).toBeNull();
    expect(logged).toHaveLength(2);
  });
});

describe("on macOS", () => {
  it("is the app in the system's list, written only when it is not so", async () => {
    const { signIn, list } = rig("darwin");
    await signIn.agree(true);
    await signIn.agree(true);
    expect([list.isOpen, list.writes]).toEqual([true, 1]);
    await signIn.set(false);
    expect([list.isOpen, list.writes]).toEqual([false, 2]);
  });
});

describe("a LEMON that the system cannot start", () => {
  const systems = ["linux", "win32", "darwin"] as const;

  it("says that it is not installed, and writes no entry", async () => {
    for (const system of systems) {
      const { signIn, list, logged } = rig(system, { packaged: false });
      expect(await refusedBy(signIn.set(true)), system).toEqual({
        kind: "unsupported",
        code: "reachable.refused.notInstalled",
      });
      await signIn.agree(true);
      expect(logged).toEqual([
        "This copy of LEMON is not installed, so it cannot start when you sign in.",
      ]);
      // An entry of the installed one is not taken away by this one.
      await signIn.set(false);
      await signIn.agree(false);
      expect([logged.length, list.writes]).toEqual([1, 0]);
    }
    expect(existsSync(join(box, ".config"))).toBe(false);
  });

  it("says that it has a data folder of its own", async () => {
    for (const system of systems) {
      const { signIn, list } = rig(system, { env: { LEMONADE_ROOT: join(box, "own") } });
      expect(await refusedBy(signIn.set(true)), system).toEqual({
        kind: "unsupported",
        code: "reachable.refused.folder",
      });
      expect(list.writes).toBe(0);
    }
  });

  it("says it in the words of the app", () => {
    for (const say of SENTENCES) expect(tc({ ...say, text: "not known" })).toBe(say.text);
  });
});
