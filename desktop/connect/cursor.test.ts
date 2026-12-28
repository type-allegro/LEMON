// The entries of Cursor (docs/desktop.md sections 4.1 and 4.6).
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { disk } from "../testing/memoryDisk.ts";
import { hostOf } from "./command.ts";
import { CURSOR_ALLOW, cursorHooksSpec } from "./cursor.ts";
import { SpliceError } from "./jsonc.ts";
import { Sandbox } from "./sandbox.test.ts";

// Every sandbox of this file is on the memory disk (desktop/testing/memoryDisk.ts): Connect writes a record and a
// file by temporary file and rename for each of its files, and on the real disk of a loaded Windows
// machine those writes took longer than a test's 5 s. Other paths stay on the real disk.
vi.mock("node:fs", async (actual) => {
  const memory = await import("../testing/memoryDisk.ts");
  return memory.memoryFs(memory.disk, await actual<typeof import("node:fs")>());
});
vi.mock("node:fs/promises", async (actual) => {
  const memory = await import("../testing/memoryDisk.ts");
  return memory.memoryPromises(memory.disk, await actual<typeof import("node:fs/promises")>());
});

const ROOT = "/home/u/.local/share/lemonade";

const spec = (root = ROOT, platform: NodeJS.Platform = "linux") =>
  cursorHooksSpec("/x/hooks.json", hostOf(root, platform));
const connected = (text: string | null = null, root = ROOT, platform: NodeJS.Platform = "linux") =>
  spec(root, platform).connect(text, null).text;
const disconnected = (text: string) => spec().undo(text, null);

type Handler = Record<string, unknown>;
type File = { version?: number; hooks: Record<string, Handler[]> } & Record<string, unknown>;
const parse = (text: string) => JSON.parse(text) as File;

const handler = (timeout = 10): Handler => ({
  command: `"${ROOT}/bin/lemonade-host" hook cursor`,
  timeout,
});

describe("Cursor hooks", () => {
  it("writes version 1, the nine hooks that tell and the two that answer", () => {
    const doc = parse(connected());
    expect(doc.version).toBe(1);
    expect(Object.keys(doc.hooks)).toEqual([
      "sessionStart",
      "beforeSubmitPrompt",
      "preToolUse",
      "beforeShellExecution",
      "beforeMCPExecution",
      "afterFileEdit",
      "postToolUse",
      "postToolUseFailure",
      "afterAgentResponse",
      "stop",
      "sessionEnd",
    ]);
    // An answer can take the 5 minutes of section 7.6, so these two wait longer.
    for (const [hook, list] of Object.entries(doc.hooks))
      expect(list, hook).toEqual([handler(hook.endsWith("Execution") ? 600 : 10)]);
  });

  it("runs through PowerShell on Windows, with forward slashes and the .exe", () => {
    const root = "C:\\Users\\Ann Lee\\AppData\\Local\\lemonade";
    expect(parse(connected(null, root, "win32")).hooks.stop).toEqual([
      {
        command: '& "C:/Users/Ann Lee/AppData/Local/lemonade/bin/lemonade-host.exe" hook cursor',
        timeout: 10,
      },
    ]);
  });

  it("creates the file, and a second run changes nothing", () => {
    const first = connected();
    expect(connected(first)).toBe(first);
    expect(connected("")).toBe(first);
  });

  it("keeps other keys, the version, other hooks and their order", () => {
    const user = {
      version: 1,
      extra: { a: 1 },
      hooks: {
        stop: [{ command: "./mine.sh" }],
        beforeReadFile: [{ command: "./guard.sh", matcher: "rm" }],
      },
    };
    const text = connected(JSON.stringify(user));
    const doc = parse(text);
    expect(doc.extra).toEqual({ a: 1 });
    expect(doc.hooks.beforeReadFile).toEqual(user.hooks.beforeReadFile);
    expect(doc.hooks.stop).toEqual([{ command: "./mine.sh" }, handler()]);
    expect(connected(text)).toBe(text);
    // A version of the file is the person's.
    expect(parse(connected('{"version":2}')).version).toBe(2);
  });

  it("replaces an earlier LEMON handler in place and never leaves two", () => {
    const old = (root: string) => ({
      command: `"${root}/bin/lemonade-host" hook cursor --root "${root}"`,
      timeout: 3,
    });
    const text = JSON.stringify({
      hooks: { stop: [{ command: "a.sh" }, old("/old"), { command: "b.sh" }, old("/older")] },
    });
    expect(parse(connected(text)).hooks.stop).toEqual([
      { command: "a.sh" },
      handler(),
      { command: "b.sh" },
    ]);
  });

  it("refuses invalid JSON and wrong shapes", () => {
    for (const bad of ["{ not json", "[]", "3", '{"hooks":"x"}', '{"hooks":{"stop":{}}}']) {
      expect(() => connected(bad), bad).toThrow(SpliceError);
      expect(() => disconnected(bad), bad).toThrow(SpliceError);
    }
  });
});

describe("Disconnect Cursor", () => {
  it("removes exactly the LEMON handlers", () => {
    const user = {
      version: 1,
      hooks: { stop: [{ command: "./mine.sh" }], preToolUse: [{ command: "./pre.sh" }] },
    };
    expect(JSON.parse(disconnected(connected(JSON.stringify(user))))).toEqual(user);
  });

  it("leaves a version it did not write, and changes nothing twice", () => {
    const gone = disconnected(connected());
    expect(JSON.parse(gone)).toEqual({ version: 1 });
    expect(disconnected(gone)).toBe(gone);
  });

  it("takes back the version it wrote, unless a hook of somebody else needs it", async () => {
    const sb = new Sandbox(disk.root);
    try {
      const file = sb.file("cursor", "hooks.json");
      await sb.connect("cursor");
      sb.write(file, sb.read(file).replace("{", '{\n  "mine": 1,'));
      await sb.disconnect("cursor");
      expect(JSON.parse(sb.read(file))).toEqual({ mine: 1 });
      sb.write(file, "{}");
      await sb.connect("cursor");
      const doc = parse(sb.read(file));
      doc.hooks.stop?.push({ command: "./mine.sh" });
      sb.write(file, JSON.stringify(doc));
      await sb.disconnect("cursor");
      expect(JSON.parse(sb.read(file))).toEqual({
        version: 1,
        hooks: { stop: [{ command: "./mine.sh" }] },
      });
    } finally {
      sb.dispose();
    }
  });
});

describe("connect cursor", () => {
  it("registers the hooks, the MCP server, the permission and the skill, and nothing else", async () => {
    const sb = new Sandbox(disk.root);
    try {
      expect((await sb.connect("cursor")).failed).toEqual([]);
      expect(JSON.parse(sb.read(join(sb.home, ".cursor", "mcp.json")))).toEqual({
        mcpServers: { lemonade: { command: sb.bin, args: ["mcp"] } },
      });
      expect(JSON.parse(sb.read(join(sb.home, ".cursor", "cli-config.json")))).toEqual({
        permissions: { allow: ["Mcp(lemonade:*)"] },
      });
      expect(readdirSync(sb.home)).toEqual([".cursor"]);
      expect(readdirSync(join(sb.home, ".cursor")).sort()).toEqual([
        "cli-config.json",
        "hooks.json",
        "mcp.json",
        "skills",
      ]);
      await sb.disconnect("cursor");
      expect(readdirSync(sb.home)).toEqual([]);
    } finally {
      sb.dispose();
    }
  });
});

describe("CN11: permissions.allow of cli-config.json", () => {
  it.each([
    [
      "other entries",
      '{\n  "permissions": {\n    "allow": ["Shell(ls)", "Read(**)"],\n    "deny": []\n  }\n}\n',
    ],
    ["no entry", '{\n  "version": 1\n}\n'],
    ["an empty list", '{ "permissions": { "allow": [] } }'],
    ["no file", null],
  ])("adds Mcp(lemonade:*) once and removes it again (%s)", async (_name, original) => {
    const sb = new Sandbox(disk.root);
    try {
      const file = sb.file("cursor", "cli-config.json");
      if (original !== null) sb.write(file, original);
      const before = sb.snapshot();
      await sb.connect("cursor");
      await sb.connect("cursor");
      const allow = JSON.parse(sb.read(file)).permissions.allow as string[];
      expect(allow.filter((e) => e === CURSOR_ALLOW)).toHaveLength(1);
      const others = original === null ? [] : (JSON.parse(original).permissions?.allow ?? []);
      expect(allow.filter((e) => e !== CURSOR_ALLOW)).toEqual(others);
      // With the file as Connect left it, the bytes come back.
      expect((await sb.disconnect("cursor")).failed).toEqual([]);
      expect(sb.snapshot()).toEqual(before);
      // Another program edits the file after Connect: only LEMON's element goes.
      await sb.connect("cursor");
      sb.write(file, sb.read(file).replace(/\r?\n?}\s*$/, ',\n"model":"x"\n}'));
      expect((await sb.disconnect("cursor")).failed).toEqual([]);
      const left = JSON.parse(sb.read(file));
      expect(left.permissions?.allow ?? []).toEqual(others);
      expect(left.model).toBe("x");
    } finally {
      sb.dispose();
    }
  });
});
