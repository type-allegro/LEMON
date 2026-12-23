// The lemon command (docs/extension.md section 21.1, check O14): `lemon.installCli` puts
// `<root>/bin` on PATH through the extension's environment variable collection.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  CLI_COMMANDS,
  cliFolder,
  cliPath,
  installCli,
  registerCli,
  type InstallCliDeps,
} from "./cli";
import type { Lemon } from "./extension";

// What `registerCli` uses of VS Code: the setting `lemon.root` and its change event.
const window = vi.hoisted(() => ({
  root: "",
  listeners: [] as ((event: { affectsConfiguration(key: string): boolean }) => void)[],
}));
vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: () => window.root }),
    onDidChangeConfiguration: (listener: (typeof window.listeners)[number]) => {
      window.listeners.push(listener);
      return { dispose: () => {} };
    },
  },
  commands: { registerCommand: () => ({ dispose: () => {} }) },
}));

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const en = read("package.nls.json");
const ko = read("package.nls.ko.json");

/** The English and Korean palette titles of a contributed command. */
function titles(id: string): [string, string] {
  const command = manifest.contributes.commands.find((c: { command: string }) => c.command === id);
  const key = String(command?.title ?? "").replace(/^%|%$/g, "");
  return [en[key], ko[key]];
}

describe("cli", () => {
  it("contributes each command of the slice with an English and a Korean title", () => {
    for (const id of CLI_COMMANDS) {
      const [english, korean] = titles(id);
      expect(english, id).toMatch(/\w/);
      expect(korean, id).toMatch(/[\uac00-\ud7a3]/);
    }
  });

  it("names the folder and the path of the command for each system", () => {
    expect(cliFolder("C:\\Users\\a\\lemon-vscode", "win32")).toBe(
      "C:\\Users\\a\\lemon-vscode\\bin",
    );
    expect(cliPath("C:\\Users\\a\\lemon-vscode", "win32")).toBe(
      "C:\\Users\\a\\lemon-vscode\\bin\\lemon.exe",
    );
    expect(cliFolder("/home/a/.local/share/lemon-vscode", "linux")).toBe(
      "/home/a/.local/share/lemon-vscode/bin",
    );
    expect(cliPath("/Users/a/Library/Application Support/lemon-vscode", "darwin")).toBe(
      "/Users/a/Library/Application Support/lemon-vscode/bin/lemon",
    );
  });
});

/** An environment variable collection that keeps what it was told, one mutator per variable. */
function fakeCollection() {
  const set = new Map<string, { type: string; value: string; options: unknown }>();
  return {
    set,
    persistent: false,
    description: undefined as string | undefined,
    get: (variable: string) => set.get(variable),
    prepend(variable: string, value: string, options?: unknown) {
      set.set(variable, { type: "prepend", value, options });
    },
    replace(variable: string, value: string, options?: unknown) {
      set.set(variable, { type: "replace", value, options });
    },
    delete(variable: string) {
      set.delete(variable);
    },
    /** What a new terminal gets. */
    values: () => Object.fromEntries([...set].map(([name, m]) => [name, m.value])),
  };
}

/** A collection that records what it was told, and a message box that answers as told. */
function rig(
  options: {
    root?: string;
    rootIsSet?: boolean;
    platform?: NodeJS.Platform;
    installed?: boolean;
    choose?: boolean;
  } = {},
) {
  const shown: { message: string; button: string }[] = [];
  const copied: string[] = [];
  const collection = fakeCollection();
  const texts: Record<string, string> = {
    "cli.pathDescription": "Puts the lemon command on PATH",
    "cli.pathAdded": "The lemon command is at {path}. New terminals have it on PATH.",
    "cli.pathAddedNotInstalled":
      "New terminals have {path} on PATH. It appears once LEMON connects.",
    "cli.copyPath": "Copy Path",
  };
  const deps: InstallCliDeps = {
    collection,
    root: options.root ?? "/home/a/.local/share/lemon-vscode",
    rootIsSet: options.rootIsSet ?? false,
    platform: options.platform ?? "linux",
    t: (key, args) =>
      (texts[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(args?.[name] ?? "")),
    exists: async () => options.installed ?? true,
    show: async (message, button) => {
      shown.push({ message, button });
      return options.choose ? button : undefined;
    },
    copy: async (text) => void copied.push(text),
  };
  return { deps, collection, shown, copied };
}

describe("lemon.installCli (O14)", () => {
  it("prepends <root>/bin to PATH through the collection, persistently", async () => {
    const { deps, collection } = rig();
    const path = await installCli(deps);
    expect(path).toBe("/home/a/.local/share/lemon-vscode/bin/lemon");
    expect(collection.persistent).toBe(true);
    expect(collection.description).toBe("Puts the lemon command on PATH");
    expect([...collection.set]).toEqual([
      [
        "PATH",
        {
          type: "prepend",
          value: "/home/a/.local/share/lemon-vscode/bin:",
          options: { applyAtProcessCreation: true, applyAtShellIntegration: true },
        },
      ],
    ]);
  });

  it("names the root of the setting to the terminals too, and takes it back without it", async () => {
    const set = rig({ root: "/data/lemon", rootIsSet: true });
    await installCli(set.deps);
    expect(set.collection.values()).toEqual({
      PATH: "/data/lemon/bin:",
      LEMON_ROOT: "/data/lemon",
    });
    expect(set.collection.set.get("LEMON_ROOT")).toMatchObject({
      type: "replace",
      options: { applyAtProcessCreation: true, applyAtShellIntegration: true },
    });
    await installCli({ ...set.deps, root: "/home/a/.local/share/lemon-vscode", rootIsSet: false });
    expect(set.collection.values()).toEqual({ PATH: "/home/a/.local/share/lemon-vscode/bin:" });
  });

  it("separates entries with ; on Windows", async () => {
    const { deps, collection } = rig({
      root: "C:\\Users\\a\\AppData\\Local\\lemon-vscode",
      platform: "win32",
    });
    const path = await installCli(deps);
    expect(path).toBe("C:\\Users\\a\\AppData\\Local\\lemon-vscode\\bin\\lemon.exe");
    expect(collection.values().PATH).toBe("C:\\Users\\a\\AppData\\Local\\lemon-vscode\\bin;");
  });

  it("shows the absolute path for other shells and copies it when asked", async () => {
    const quiet = rig();
    await installCli(quiet.deps);
    expect(quiet.shown).toEqual([
      {
        message:
          "The lemon command is at /home/a/.local/share/lemon-vscode/bin/lemon. New terminals have it on PATH.",
        button: "Copy Path",
      },
    ]);
    expect(quiet.copied).toEqual([]);
    const asked = rig({ choose: true });
    await installCli(asked.deps);
    expect(asked.copied).toEqual(["/home/a/.local/share/lemon-vscode/bin/lemon"]);
  });

  it("still puts the folder on PATH when the command is not installed yet, and says so", async () => {
    const { deps, collection, shown } = rig({ installed: false });
    await installCli(deps);
    expect(collection.set.size).toBe(1);
    expect(shown[0]?.message).toContain("It appears once LEMON connects.");
  });
});

/** `registerCli` in a window whose setting `lemon.root` the test changes. */
function registered(collection: ReturnType<typeof fakeCollection>) {
  window.listeners.length = 0;
  registerCli({
    context: { environmentVariableCollection: collection },
    service: { currentRoot: () => window.root || "/home/a/.local/share/lemon-vscode" },
  } as unknown as Lemon);
  return (key: string) =>
    window.listeners.forEach((listener) => listener({ affectsConfiguration: (k) => k === key }));
}

describe("the terminals after lemon.root changes", () => {
  const fallback = "/home/a/.local/share/lemon-vscode";
  const platform = process.platform;

  it("leaves terminals alone while the command was never put on PATH", () => {
    const collection = fakeCollection();
    window.root = "/data/lemon";
    registered(collection)("lemon.root");
    expect(collection.values()).toEqual({});
  });

  it("follows the setting, and clears LEMON_ROOT when the setting goes", () => {
    const collection = fakeCollection();
    // Put on PATH in an earlier window, before the setting was made.
    collection.prepend("PATH", `${fallback}/bin:`);
    window.root = "/data/lemon";
    const changed = registered(collection);
    const path = (root: string) => cliFolder(root, platform) + (platform === "win32" ? ";" : ":");
    // What changed while no window was open is taken over at once.
    expect(collection.values()).toEqual({ PATH: path("/data/lemon"), LEMON_ROOT: "/data/lemon" });
    window.root = "/data/other";
    changed("lemon.follow.enabled");
    expect(collection.values().LEMON_ROOT).toBe("/data/lemon");
    changed("lemon.root");
    expect(collection.values()).toEqual({ PATH: path("/data/other"), LEMON_ROOT: "/data/other" });
    window.root = "";
    changed("lemon.root");
    expect(collection.values()).toEqual({ PATH: path(fallback) });
  });
});
