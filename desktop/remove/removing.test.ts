// Removing LEMON from its window (docs/desktop.md section 18.4). Nothing is started here: the programs
// and the steps of macOS are only written down.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentState } from "../../shared/bridge.ts";
import type { Coded, Tool } from "../../shared/journal.ts";
import { tc } from "../../ui/l10n/index.ts";
import { HostError } from "../host/client.ts";
import { SENTENCES, createRemoving, type RemovingOptions } from "./removing.ts";

type System = "linux" | "win32" | "darwin";
let box = "";
let root = "";
beforeEach(() => {
  box = mkdtempSync(join(tmpdir(), "lemonade remove 제거 "));
  root = join(box, "data", "lemonade");
  write(join(root, "app", "settings.json"), "12345");
  write(join(root, "bin", "version"), "123");
});
afterEach(() => rmSync(box, { recursive: true, force: true }));

function write(path: string, content = ""): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}

const agent = (tool: Tool, connected: AgentState["connected"]): AgentState => ({
  agent: tool,
  version: "1.0.0",
  signedIn: "yes",
  connected,
  folders: [],
  trust: "ok",
});

const FOLDER = {
  linux: [".local", "opt", "lemonade"],
  win32: ["Local", "Programs", "lemonade"],
  darwin: ["Applications", "LEMON.app"],
};
const PROGRAM = {
  linux: ["lemonade-bin"],
  win32: ["lemonade-app.exe"],
  darwin: ["Contents", "MacOS", "lemonade-app"],
};
const folderOf = (system: System) => join(box, ...FOLDER[system]);

/** An installed LEMON of `system`, and everything that is done to remove it, in order. */
function rig(system: System, more: Partial<RemovingOptions> = {}) {
  const folder = folderOf(system);
  write(join(folder, ...PROGRAM[system]));
  if (system !== "darwin") {
    write(join(folder, "lemonade-build.json"), "{}");
    write(join(folder, system === "win32" ? "uninstall.exe" : "uninstall.sh"));
  }
  write(join(box, ".local", "share", "applications", "lemonade.desktop"));
  write(join(box, "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "LEMON.lnk"));
  const done: unknown[] = [];
  const told: Coded[] = [];
  const step = (name: string) => () =>
    void done.push(`${name}${existsSync(root) ? "" : " (no records)"}`);
  const removing = createRemoving({
    own: {
      packaged: true,
      execPath: join(folder, ...PROGRAM[system]),
      platform: system,
      home: box,
      env: { LOCALAPPDATA: join(box, "Local"), APPDATA: join(box, "Roaming") },
    },
    root,
    agents: async () => [
      agent("claude-code", "yes"),
      agent("codex", "part"),
      agent("cursor", "no"),
    ],
    works: async () => false,
    start: async ({ program, args, cwd }) => void done.push({ program, args, cwd }),
    async disconnect() {
      step("disconnect")();
      return [];
    },
    async stopHost() {
      step("stop the host")();
      return true;
    },
    async trash(path) {
      step(`trash ${path}`)();
    },
    tell: (what) => void told.push(what),
    quit: step("end"),
    log: () => undefined,
    ...more,
  });
  return { removing, done, told, folder };
}

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof HostError ? error.code : error),
  );
const own = (system: System, more: object) => ({
  packaged: true,
  execPath: join(folderOf(system), ...PROGRAM[system]),
  platform: system,
  home: box,
  env: { LOCALAPPDATA: join(box, "Local") },
  ...more,
});

describe("what removing LEMON takes", () => {
  it("is the program, its entry, the agents that hold its entries, and the records", async () => {
    const common = {
      can: true,
      why: null,
      agents: ["claude-code", "codex"],
      records: { path: join("~", "data", "lemonade"), bytes: 8 },
    };
    const { removing, done } = rig("linux");
    expect(await removing.look()).toEqual({
      ...common,
      program: [
        join("~", ".local", "opt", "lemonade"),
        join("~", ".local", "share", "applications", "lemonade.desktop"),
      ],
    });
    expect(done).toEqual([]);
    expect(await rig("win32").removing.look()).toEqual({
      ...common,
      program: [
        join("~", "Local", "Programs", "lemonade"),
        join("~", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "LEMON.lnk"),
      ],
    });
    expect(await rig("darwin").removing.look()).toEqual({
      ...common,
      program: [join("~", "Applications", "LEMON.app")],
    });
  });

  it("names no entry that is not there", async () => {
    const { removing } = rig("linux");
    rmSync(join(box, ".local", "share", "applications", "lemonade.desktop"));
    expect((await removing.look()).program).toEqual([join("~", ".local", "opt", "lemonade")]);
  });

  it("is nothing for a LEMON that is not installed, and says why", async () => {
    mkdirSync(join(box, "unpacked"));
    write(join(box, "unpacked", "uninstall.sh"));
    write(join(box, "unpacked", "lemonade-build.json"));
    const others: [System, object][] = [
      ["linux", { packaged: false }],
      ["win32", { packaged: false }],
      ["darwin", { packaged: false }],
      // The unpacked package has an uninstaller too, which would remove the installed LEMON.
      ["linux", { execPath: join(box, "unpacked", "lemonade-bin") }],
    ];
    for (const [system, more] of others) {
      const { removing, done } = rig(system, { own: own(system, more) });
      expect(await removing.look()).toMatchObject({
        can: false,
        why: { code: "remove.refused.notInstalled", args: {} },
        program: [],
        agents: ["claude-code", "codex"],
      });
      expect(await refusal(removing.remove(true))).toBe("remove.refused.notInstalled");
      expect(done).toEqual([]);
    }
    for (const system of ["linux", "win32"] as const) {
      const { removing, folder } = rig(system);
      rmSync(join(folder, system === "win32" ? "uninstall.exe" : "uninstall.sh"));
      expect((await removing.look()).can).toBe(false);
    }
    // A disk image that was opened and not copied cannot be moved to the Trash.
    const image = rig("darwin", { mayWrite: async () => false });
    expect((await image.removing.look()).can).toBe(false);
  });
});

describe("Remove LEMON", () => {
  it("starts the uninstaller of the installed folder and ends LEMON", async () => {
    for (const records of [false, true]) {
      const data = records ? ["--with-data"] : [];
      const linux = rig("linux");
      expect(await linux.removing.remove(records)).toBeNull();
      const script = join(linux.folder, "uninstall.sh");
      expect(linux.done).toEqual([
        { program: "/bin/sh", args: [script, ...data], cwd: box },
        "end",
      ]);
      const windows = rig("win32");
      expect(await windows.removing.remove(records)).toBeNull();
      const program = join(windows.folder, "uninstall.exe");
      expect(windows.done).toEqual([{ program, args: ["--quiet", ...data], cwd: box }, "end"]);
      // The uninstaller removes the records, and not this program.
      expect(existsSync(root)).toBe(true);
    }
  });

  it("does the steps itself on macOS, in their order", async () => {
    const kept = rig("darwin");
    await kept.removing.remove(false);
    const trash = `trash ${kept.folder}`;
    expect(kept.done).toEqual(["disconnect", "stop the host", trash, "end"]);
    expect(existsSync(root)).toBe(true);
    const gone = rig("darwin");
    await gone.removing.remove(true);
    expect(gone.done).toEqual([
      "disconnect",
      "stop the host",
      `${trash} (no records)`,
      "end (no records)",
    ]);
    expect(existsSync(join(box, "data"))).toBe(true);
    expect([kept.told, gone.told]).toEqual([[], []]);
  });

  it("is refused while work runs", async () => {
    for (const system of ["linux", "win32", "darwin"] as const) {
      const { removing, done } = rig(system, { works: async () => true });
      expect(await refusal(removing.remove(true))).toBe("remove.refused.works");
      expect(done).toEqual([]);
    }
    expect(existsSync(root)).toBe(true);
  });

  it("goes on with LEMON when the uninstaller does not start", async () => {
    const start = () => Promise.reject(new Error("ENOENT"));
    const { removing, done } = rig("linux", { start });
    expect(await refusal(removing.remove(true))).toBe("remove.refused.start");
    expect(done).toEqual([]);
  });

  it("begins once, however often it is pressed", async () => {
    const { removing, done } = rig("linux");
    await Promise.all([removing.remove(true), removing.remove(true)]);
    expect(done).toHaveLength(2);
  });

  it("removes nothing on macOS when the agents or the host stand in the way", async () => {
    const disconnect = () => Promise.reject(new Error("no texts"));
    const agents = rig("darwin", { disconnect });
    expect(await refusal(agents.removing.remove(true))).toBe("remove.refused.agents");
    expect(agents.done).toEqual([]);
    const host = rig("darwin", { stopHost: async () => false });
    expect(await refusal(host.removing.remove(true))).toBe("remove.refused.host");
    expect(host.done).toEqual(["disconnect"]);
    expect(existsSync(root)).toBe(true);
  });

  it("names on macOS what is left, and removes the rest", async () => {
    const path = "~/.codex/hooks.json";
    const { removing, done, told, folder } = rig("darwin", {
      disconnect: async () => [{ agent: "codex", path, reason: "It is held." }],
      trash: () => Promise.reject(new Error("no")),
    });
    await removing.remove(true);
    expect(done).toEqual(["stop the host", "end (no records)"]);
    expect(told).toHaveLength(1);
    expect(told[0]!.code).toBe("remove.left");
    expect(told[0]!.args.left).toBe(
      `\n${path}: It is held.\n${join("~", "Applications", "LEMON.app")}`,
    );
    expect(existsSync(folder)).toBe(true);
  });

  it("leaves a folder alone on macOS that is not one of LEMON", async () => {
    // A wrong LEMONADE_ROOT: the folder of the person, or one LEMON never wrote to.
    write(join(box, "app", "x"));
    write(join(box, "other", "mine.txt"));
    for (const wrong of [box, join(box, "other")]) {
      const { removing, told } = rig("darwin", { root: wrong });
      await removing.remove(true);
      expect(existsSync(wrong)).toBe(true);
      expect(told.map(({ code }) => code)).toEqual(["remove.left"]);
    }
    expect(existsSync(join(box, "other", "mine.txt"))).toBe(true);
  });
});

describe("the sentences", () => {
  it("are in the texts of the app as the program has them", () => {
    for (const say of SENTENCES) expect(tc({ ...say, text: "not known" })).toBe(say.text);
  });
});
