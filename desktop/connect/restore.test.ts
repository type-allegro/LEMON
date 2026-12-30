// Connect then Disconnect restores every file byte for byte (docs/desktop.md section 4.3 and
// docs/extension.md section 4.15: CN1 to CN5, CN13, CN15 and CN16), and the splice engines under it.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { holds, isWindows } from "../files.test.ts";
import { disk } from "../testing/memoryDisk.ts";
import type { Tool } from "../../shared/journal.ts";
import {
  OLD_HOST,
  Sandbox,
  TOOLS,
  forward,
  genJsonFile,
  genTomlFile,
  rng,
  type Rng,
} from "./sandbox.test.ts";
import { JsonText, SpliceError, parseTree, valueOf } from "./jsonc.ts";
import { connectFiles, disconnectFiles, recordPath } from "./restore.ts";
import { sha256 } from "./text.ts";
import { parseToml, removeTable, setTable } from "./toml.ts";

// CN1 and CN2 run 800 sandboxes on the memory disk; every other path, and so every other test of
// this file, stays on the real disk (desktop/testing/memoryDisk.ts).
vi.mock("node:fs", async (actual) => {
  const memory = await import("../testing/memoryDisk.ts");
  return memory.memoryFs(memory.disk, await actual<typeof import("node:fs")>());
});
vi.mock("node:fs/promises", async (actual) => {
  const memory = await import("../testing/memoryDisk.ts");
  return memory.memoryPromises(memory.disk, await actual<typeof import("node:fs/promises")>());
});

/** The value of a JSON file without the hook groups and the table entries of `OLD_HOST`. */
function withoutOld(text: string): unknown {
  const tree = parseTree(text.replace(/^\uFEFF/, ""), true);
  const value = structuredClone(tree && valueOf(tree)) as Record<string, unknown>;
  const hooks = value.hooks as Record<string, unknown[]> | undefined;
  for (const [event, groups] of Object.entries(hooks ?? {})) {
    const left = groups.filter((group) => !JSON.stringify(group).includes(OLD_HOST));
    if (left.length === groups.length) continue;
    if (left.length > 0) (hooks as Record<string, unknown>)[event] = left;
    else delete hooks?.[event];
    if (Object.keys(hooks ?? {}).length === 0) delete value.hooks;
  }
  return value;
}

/** The lines of a TOML file that say something, without the table of LEMON. */
function tomlLines(text: string): string[] {
  const out: string[] = [];
  let lemon = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("[")) lemon = line === "[mcp_servers.lemonade]";
    if (!lemon && line.trim() !== "" && !line.startsWith("# Added by LEMON")) out.push(line);
  }
  return out;
}

/**
 * After Disconnect every file has the bytes it had before Connect. One that held entries of another
 * LEMON root has everything else it had, and none of those (section 4.14). Returns how many did.
 */
function expectBack(
  after: Map<string, string>,
  before: Map<string, string>,
  seed: string,
  failed: string[] = [],
): number {
  expect([...after.keys()], seed).toEqual([...before.keys()]);
  let held = 0;
  for (const [key, bytes] of before) {
    const [was, is] = [bytes, after.get(key) ?? ""].map((b) => Buffer.from(b, "base64").toString());
    if (!was?.includes(OLD_HOST) || failed.some((path) => path.endsWith(key))) {
      expect(after.get(key), `${seed} ${key}`).toBe(bytes);
      continue;
    }
    held++;
    expect(is, `${seed} ${key}`).not.toMatch(/lemon/i);
    if (key.endsWith(".toml")) expect(tomlLines(is ?? ""), seed).toEqual(tomlLines(was));
    else expect(withoutOld(is ?? ""), `${seed} ${key}`).toEqual(withoutOld(was));
  }
  return held;
}

/** Writes a random existing version of every file of `tool`, some of them missing. */
async function populate(sb: Sandbox, tool: Tool, r: Rng): Promise<void> {
  for (const { path } of sb.files(tool)) {
    if (!r.chance(0.7)) continue;
    const name = basename(path);
    if (name === "config.toml") {
      await sb.writeAsync(path, genTomlFile(r, { servers: true }));
    } else if (name === "SKILL.md") {
      await sb.writeAsync(path, r.chance(0.5) ? "my own notes\r\nline 2" : "");
    } else if (name === ".claude.json" || name === "mcp.json") {
      const members = r.chance(0.7)
        ? { mcpServers: r.chance(0.6) ? { other: { command: "o" } } : {}, projects: { "/p": {} } }
        : r.chance(0.1)
          ? { mcpServers: "oops" }
          : undefined;
      await sb.writeAsync(path, genJsonFile(r, { comments: false, members }));
    } else if (name === "cli-config.json") {
      const members = r.chance(0.8)
        ? { permissions: { allow: ["Shell(ls)", "Read(**)"], deny: [] } }
        : undefined;
      await sb.writeAsync(path, genJsonFile(r, { comments: false, members }));
    } else {
      const members = r.chance(0.03)
        ? { hooks: "oops" }
        : r.chance(0.3)
          ? { permissions: { allow: r.chance(0.5) ? ["Bash(ls:*)"] : [] } }
          : undefined;
      const comments = name === "settings.json";
      await sb.writeAsync(path, genJsonFile(r, { comments, hooks: tool, members }));
    }
  }
}

async function withSandbox(check: (sb: Sandbox) => Promise<void>): Promise<void> {
  const sb = new Sandbox();
  try {
    await check(sb);
  } finally {
    sb.dispose();
  }
}

/**
 * Runs `check` for the seeds 1 to `last`, one after the other, each in its own sandbox on the
 * memory disk. On the real disk the tens of thousands of file operations of 500 seeds took the
 * disk's time under whatever else ran: a busy Windows machine took longer than the time limit, and
 * the seeds still running after it slowed the tests that came next. In memory the time is the
 * work of Connect and Disconnect alone. Every sandbox is removed, and nothing reached the real disk.
 */
async function seeds<T>(last: number, check: (seed: number) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  const served = disk.served;
  for (let seed = 1; seed <= last; seed++) out.push(await check(seed));
  expect(disk.served).toBeGreaterThan(served);
  expect(disk.paths()).toEqual([]);
  const real = await vi.importActual<typeof import("node:fs")>("node:fs");
  expect(real.existsSync(disk.root)).toBe(false);
  return out;
}

describe("CN1: 500 generated files, Connect then Disconnect", () => {
  it("restores the bytes, or removes the file that did not exist", async () => {
    let held = 0;
    const results = await seeds(500, async (seed) => {
      const sb = new Sandbox(disk.root);
      try {
        const r = rng(seed);
        const tool = TOOLS[seed % 3] as Tool;
        await populate(sb, tool, r);
        const before = await sb.snapshotAsync();
        const first = await sb.connect(tool);
        const mid = await sb.snapshotAsync();
        expect(mid, `seed ${seed}`).not.toEqual(before);
        // A file that fails has its bytes and no record, and the others are done.
        const failed = first.failed.map(({ path, why }) => {
          expect(why, `seed ${seed}`).toBe("unreadable");
          const key = relative(sb.base, path);
          expect(mid.get(key), `seed ${seed}`).toBe(before.get(key));
          expect(existsSync(recordPath(sb.ctx(tool), path)), `seed ${seed}`).toBe(false);
          return path;
        });
        expect(first.changed.length + failed.length, `seed ${seed}`).toBeGreaterThan(1);
        // CN4 on the way: a second Connect changes nothing.
        const second = await sb.connect(tool);
        expect(second, `seed ${seed}`).toEqual({ changed: [], failed: first.failed });
        expect(await sb.snapshotAsync(), `seed ${seed}`).toEqual(mid);
        const out = await sb.disconnect(tool);
        expect(out.failed.length, `seed ${seed}`).toBeLessThanOrEqual(failed.length);
        held += expectBack(await sb.snapshotAsync(), before, `seed ${seed}`, failed);
        if (failed.length > 0) return "refused";
        return "connected";
      } finally {
        await sb.disposeAsync();
      }
    });
    expect(results.filter((r) => r === "connected").length).toBeGreaterThan(400);
    expect(results.filter((r) => r === "refused").length).toBeGreaterThan(10);
    expect(held).toBeGreaterThan(20);
  }, 120_000);
});

describe("CN2: 300 generated TOML files, Connect then Disconnect", () => {
  it("leaves config.toml identical, and the table is valid TOML meanwhile", async () => {
    let held = 0;
    await seeds(300, async (seed) => {
      const sb = new Sandbox(disk.root);
      try {
        const r = rng(seed * 7919);
        const text = genTomlFile(r, { servers: seed % 2 === 0 });
        expect(parseToml(text), `generator seed ${seed}`).not.toBeNull();
        const file = await sb.writeAsync(join(sb.codexHome, "config.toml"), text);
        const before = await sb.snapshotAsync();
        expect((await sb.connect("codex")).failed, `seed ${seed}`).toEqual([]);
        const now = parseToml(sb.read(file));
        expect(now, `seed ${seed}`).not.toBeNull();
        const lemon = now?.tables.find((t) => t.path.join(".") === "mcp_servers.lemonade");
        expect(lemon?.values.tool_timeout_sec, `seed ${seed}`).toBe(86400);
        expect(lemon?.values.startup_timeout_sec).toBe(10);
        expect(lemon?.values.command).toBe(sb.bin);
        expect(lemon?.values.args).toEqual(["mcp"]);
        await sb.disconnect("codex");
        held += expectBack(await sb.snapshotAsync(), before, `seed ${seed}`);
      } finally {
        await sb.disposeAsync();
      }
    });
    expect(held).toBeGreaterThan(20);
  }, 120_000);
});

describe("CN3: another program changes a file after Connect", () => {
  it("keeps the other key, returns LEMON's members to their before values", () =>
    withSandbox(async (sb) => {
      const settings = sb.write(
        sb.file("claude-code", "settings.json"),
        '{\n  "model": "x",\n  "hooks": {\n    "Stop": [{ "hooks": [{ "type": "command", "command": "mine" }] }]\n  }\n}\n',
      );
      const claudeJson = sb.write(
        sb.file("claude-code", ".claude.json"),
        JSON.stringify({ mcpServers: { lemonade: { command: "old", args: [] } } }, null, 2) + "\n",
      );
      expect((await sb.connect("claude-code")).failed).toEqual([]);
      // "Another program" adds a key to each file.
      sb.write(
        settings,
        sb.read(settings).replace('"model": "x"', '"model": "x",\n  "theme": "dark"'),
      );
      sb.write(
        claudeJson,
        sb.read(claudeJson).replace('"mcpServers"', '"numStartups": 7,\n  "mcpServers"'),
      );
      const out = await sb.disconnect("claude-code");
      expect(out.failed).toEqual([]);
      expect(out.changed).toEqual(expect.arrayContaining([settings, claudeJson]));
      const left = JSON.parse(sb.read(settings));
      expect(left).toEqual({
        model: "x",
        theme: "dark",
        hooks: { Stop: [{ hooks: [{ type: "command", command: "mine" }] }] },
      });
      const json = JSON.parse(sb.read(claudeJson));
      expect(json).toEqual({
        numStartups: 7,
        mcpServers: { lemonade: { command: "old", args: [] } },
      });
    }));
});

describe("CN4: Connect twice", () => {
  it("keeps the first record's before, and the second run leaves the file alone", () =>
    withSandbox(async (sb) => {
      const text = '{\r\n\t"mcpServers": {}\r\n}';
      const file = sb.write(sb.file("cursor", "mcp.json"), text);
      const record = () => JSON.parse(sb.read(recordPath(sb.ctx("cursor"), file)));
      await sb.connect("cursor");
      const after = sb.read(file);
      const first = record();
      expect(Buffer.from(first.before, "base64").toString("utf8")).toBe(text);
      await sb.connect("cursor");
      expect(sb.read(file)).toBe(after);
      expect(record()).toEqual(first);
      // A value that changed since is rewritten, and the record still holds the first before.
      sb.write(file, after.replace("lemonade-host", "elsewhere"));
      await sb.connect("cursor");
      expect(sb.read(file)).toBe(after);
      expect(record().before).toBe(first.before);
      await sb.disconnect("cursor");
      // The file was changed after Connect, so the members are spliced back, not the bytes.
      expect(JSON.parse(sb.read(file))).toEqual({ mcpServers: {} });
    }));
});

describe("CN13: a person's entry between two Connects", () => {
  const plus = (name: string) => (text: string) => text.replace("{", `{\n  "${name}": true,`);
  const files: { name: string; tool: Tool }[] = [
    { name: "mcp.json", tool: "cursor" },
    { name: "settings.json", tool: "claude-code" },
    { name: ".claude.json", tool: "claude-code" },
    { name: "hooks.json", tool: "codex" },
  ];
  const original = '{\n  "theme": "dark"\n}\n';
  // What the second Connect has to write anew: values an earlier LEMON wrote, or those of a LEMON
  // with another data folder, which has records of its own.
  const agains = ["an earlier LEMON", "a changed root"] as const;

  it.each(
    files.flatMap((file) =>
      agains.flatMap((again) =>
        [true, false].flatMap((existed) =>
          [false, true].map((later) => ({ ...file, again, existed, later })),
        ),
      ),
    ),
  )(
    "stays in $name, connected again after $again (existed: $existed, another after: $later)",
    ({ tool, name, again, existed, later }) =>
      withSandbox(async (sb) => {
        const file = sb.file(tool, name);
        if (existed) sb.write(file, original);
        const older = join(sb.base, "older root");
        const root = again === "a changed root" ? older : sb.root;
        const first = await connectFiles({ ...sb.ctx(tool), root }, sb.files(tool, older));
        expect(first.failed).toEqual([]);
        sb.write(file, plus("first")(sb.read(file)));
        const second = await sb.connect(tool);
        expect(second.failed).toEqual([]);
        expect(second.changed).toContain(file);
        expect(sb.read(file)).not.toContain("older root");
        if (later) sb.write(file, plus("second")(sb.read(file)));
        expect((await sb.disconnect(tool)).failed).toEqual([]);
        const names = later ? ["first", "second"] : ["first"];
        const left = JSON.parse(sb.read(file)) as Record<string, unknown>;
        // LEMON's own entries are gone, and nothing empty is left of them.
        expect(Object.keys(left).sort()).toEqual([...names, ...(existed ? ["theme"] : [])].sort());
        for (const one of names) expect(left[one]).toBe(true);
        if (existed) expect(left.theme).toBe("dark");
      }),
  );

  it("still gives the bytes back when only LEMON wrote between the two", () =>
    withSandbox(async (sb) => {
      const text = '{\r\n\t"mcpServers": {}\r\n}';
      const file = sb.write(sb.file("cursor", "mcp.json"), text);
      const before = sb.snapshot();
      await connectFiles(sb.ctx("cursor"), sb.files("cursor", join(sb.base, "older root")));
      await sb.connect("cursor");
      expect((await sb.disconnect("cursor")).failed).toEqual([]);
      expect(sb.read(file)).toBe(text);
      expect(sb.snapshot()).toEqual(before);
    }));
});

describe("CN16: what the host reads of Connect's writes", () => {
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;

  it("names the bytes of every write, of Connect and of Disconnect", () =>
    withSandbox(async (sb) => {
      const file = sb.write(sb.file("claude-code", "settings.json"), '{\n  "a": 1\n}\n');
      const record = recordPath(sb.ctx("claude-code"), file);
      const trace = join(sb.root, "connect", "removed", basename(record));
      await sb.connect("claude-code");
      const first = sha256(sb.read(file));
      expect(read(record)).toMatchObject({ path: file, afterSha256: first, wroteSha256: first });
      // The person changes the file, then LEMON's entries are written anew.
      sb.write(
        file,
        sb.read(file).replace('"a": 1', '"a": 2').replaceAll("lemon root", "elsewhere"),
      );
      await sb.connect("claude-code");
      const now = sha256(sb.read(file));
      expect(now).not.toBe(first);
      expect(read(record)).toMatchObject({ afterSha256: first, wroteSha256: now });
      expect(existsSync(trace)).toBe(false);
      expect((await sb.disconnect("claude-code")).changed).toContain(file);
      expect(JSON.parse(sb.read(file))).toEqual({ a: 2 });
      const left = sha256(sb.read(file));
      expect(read(trace)).toEqual({
        path: file,
        existed: true,
        beforeSha256: left,
        afterSha256: left,
      });
      expect(existsSync(record)).toBe(false);
      // The next Connect has a record of its own again.
      await sb.connect("claude-code");
      expect(existsSync(trace)).toBe(false);
      await sb.disconnect("claude-code");
      expect(sha256(sb.read(file))).toBe(left);
      expect(read(trace).afterSha256).toBe(left);
    }));
});

describe("CN15: the entries of another LEMON root", () => {
  /** Files of the person, one of each kind, beside those that do not exist. */
  const mine: Record<Tool, [string, string][]> = {
    "claude-code": [
      ["settings.json", '{\n  "env": { "A": "1" }\n}\n'],
      [".claude.json", '{ "numStartups": 3 }\n'],
    ],
    codex: [
      ["hooks.json", '{ "hooks": { "Stop": [{ "hooks": [] }] } }'],
      ["config.toml", 'model = "x"\n\n[mcp_servers.other]\ncommand = "o"\n'],
    ],
    cursor: [
      ["hooks.json", '{ "version": 1, "hooks": { "stop": [{ "command": "mine" }] } }\n'],
      ["mcp.json", '{ "mcpServers": { "other": { "command": "o" } } }'],
    ],
  };
  const setUp = (sb: Sandbox, tool: Tool) =>
    mine[tool].map(([name, text]) => [sb.write(sb.file(tool, name), text), text] as const);
  /** The LEMON of another data folder, with its own records. */
  const connectOlder = (sb: Sandbox, tool: Tool) => {
    const root = join(sb.base, "older root");
    return connectFiles({ ...sb.ctx(tool), root }, sb.files(tool, root));
  };
  /** No file names LEMON, and what the person had is there. */
  const expectClean = (sb: Sandbox, files: (readonly [string, string])[]) => {
    for (const [key, bytes] of sb.snapshot()) {
      const text = Buffer.from(bytes, "base64").toString("utf8");
      expect(`${key}: ${text}`).not.toMatch(/lemon/i);
    }
    for (const [path, text] of files) {
      if (path.endsWith(".json")) expect(JSON.parse(sb.read(path))).toEqual(JSON.parse(text));
      else expect(sb.read(path)).toBe(text);
    }
  };

  it.each(TOOLS)(
    "a second Connect of %s from a changed root, then Disconnect, leaves none",
    (tool) =>
      withSandbox(async (sb) => {
        const files = setUp(sb, tool);
        expect((await connectOlder(sb, tool)).failed).toEqual([]);
        expect((await sb.connect(tool)).failed).toEqual([]);
        expect((await sb.disconnect(tool)).failed).toEqual([]);
        expectClean(sb, files);
      }),
  );

  it.each(TOOLS)("the same for %s after the person changed the files in between", (tool) =>
    withSandbox(async (sb) => {
      const files = setUp(sb, tool);
      await connectOlder(sb, tool);
      await sb.connect(tool);
      for (const [path] of files) sb.write(path, sb.read(path) + "\n");
      expect((await sb.disconnect(tool)).failed).toEqual([]);
      expectClean(
        sb,
        files.filter(([path]) => path.endsWith(".json")),
      );
    }),
  );

  it.each(TOOLS)(
    "a record of an earlier version whose backup of %s holds them gives none back",
    (tool) =>
      withSandbox(async (sb) => {
        const files = setUp(sb, tool);
        await connectOlder(sb, tool);
        const held = files.map(([path]) => sb.read(path));
        await sb.connect(tool);
        for (const [at, [path]] of files.entries()) {
          const file = recordPath(sb.ctx(tool), path);
          expect(existsSync(file)).toBe(true);
          const { wroteSha256: _, ...record } = JSON.parse(sb.read(file));
          const before = held[at] as string;
          expect(before).toContain("older root");
          sb.write(
            file,
            JSON.stringify({
              ...record,
              before: Buffer.from(before).toString("base64"),
              beforeSha256: sha256(before),
            }),
          );
        }
        expect((await sb.disconnect(tool)).failed).toEqual([]);
        expectClean(sb, files);
      }),
  );

  it.each(TOOLS)("Disconnect of %s finds the entries when every record is lost", (tool) =>
    withSandbox(async (sb) => {
      const files = setUp(sb, tool);
      await connectOlder(sb, tool);
      const fresh = await disconnectFiles(sb.ctx(tool), sb.files(tool));
      expect(fresh.failed).toEqual([]);
      expectClean(sb, files);
    }),
  );

  it("takes the hooks of an older version out of events this version does not use", () =>
    withSandbox(async (sb) => {
      const handler = { type: "command", command: OLD_HOST, args: ["hook", "claude-code"] };
      const text = JSON.stringify({
        hooks: {
          PostToolUse: [{ hooks: [handler] }],
          PreToolUse: [{ hooks: [handler] }],
          Stop: [{ hooks: [{ command: "a" }, handler] }],
        },
      });
      const file = sb.write(sb.file("claude-code", "settings.json"), text);
      await sb.connect("claude-code");
      const { hooks } = JSON.parse(sb.read(file));
      expect(hooks.PostToolUse).toBeUndefined();
      expect(hooks.PreToolUse).toHaveLength(1);
      expect(JSON.stringify(hooks)).not.toContain(JSON.stringify(OLD_HOST));
      expect(hooks.Stop).toEqual([{ hooks: [{ command: "a" }] }]);
      await sb.disconnect("claude-code");
      expect(JSON.parse(sb.read(file))).toEqual({
        hooks: { Stop: [{ hooks: [{ command: "a" }] }] },
      });
    }));
});

describe.runIf(isWindows)("a file that another program holds", () => {
  const TEXT = '{ "hooks": {},   "mine": 1 }\n';

  it("is waited for, and nothing the person had is forgotten", () =>
    withSandbox(async (sb) => {
      const hooks = sb.write(sb.file("codex", "hooks.json"), TEXT);
      const record = recordPath(sb.ctx("codex"), hooks);
      await holds(hooks, 100);
      expect((await sb.connect("codex")).failed).toEqual([]);
      // What the person had is in this record alone.
      sb.write(hooks, sb.read(hooks).replace('"timeout": 10', '"timeout": 99'));
      await holds(record, 100);
      expect((await sb.connect("codex")).failed).toEqual([]);
      await holds(record, 100);
      expect((await sb.disconnect("codex")).failed).toEqual([]);
      expect(sb.read(hooks)).toBe(TEXT);
      expect(existsSync(record)).toBe(false);
    }));

  it("is named when it stays held, and Disconnect gives everything back later", () =>
    withSandbox(async (sb) => {
      const hooks = sb.write(sb.file("codex", "hooks.json"), TEXT);
      const record = recordPath(sb.ctx("codex"), hooks);
      await sb.connect("codex");
      const connected = sb.read(hooks);
      const letGo = await holds(record);
      expect((await sb.disconnect("codex")).failed).toEqual([
        { path: hooks, why: "notWritten", code: "EBUSY" },
      ]);
      await letGo();
      expect([sb.read(hooks), existsSync(record)]).toEqual([connected, true]);
      expect((await sb.disconnect("codex")).failed).toEqual([]);
      expect(sb.read(hooks)).toBe(TEXT);
    }));
});

describe("CN5: an invalid file", () => {
  it("is refused and named, has no record, and the other files are connected", () =>
    withSandbox(async (sb) => {
      const hooks = sb.write(sb.file("codex", "hooks.json"), '{ "hooks": ');
      const config = sb.write(sb.file("codex", "config.toml"), "a = 1\n");
      const out = await sb.connect("codex");
      expect(out.failed).toEqual([{ path: hooks, why: "unreadable" }]);
      expect(sb.read(hooks)).toBe('{ "hooks": ');
      expect(existsSync(recordPath(sb.ctx("codex"), hooks))).toBe(false);
      expect(sb.read(config)).toContain(forward(sb.root));
      expect((await sb.disconnect("codex")).failed).toEqual([]);
      expect(sb.read(config)).toBe("a = 1\n");
      // The same for TOML.
      sb.write(hooks, "{}\n");
      sb.write(config, "a = = 1\n");
      expect((await sb.connect("codex")).failed).toEqual([{ path: config, why: "unreadable" }]);
      expect(sb.read(config)).toBe("a = = 1\n");
      await sb.disconnect("codex");
      expect(sb.read(hooks)).toBe("{}\n");
      expect(readdirSync(sb.codexHome).sort()).toEqual(["config.toml", "hooks.json"]);
    }));

  it("is refused when it is not UTF-8, because its bytes would not come back", () =>
    withSandbox(async (sb) => {
      const file = sb.file("codex", "config.toml");
      const bytes = Buffer.from([0x23, 0xff, 0xfe, 0x0a]);
      sb.write(file, bytes);
      expect((await sb.connect("codex")).failed).toEqual([{ path: file, why: "unreadable" }]);
      expect(readFileSync(file)).toEqual(bytes);
      expect((await sb.disconnect("codex")).failed).toEqual([]);
    }));
});

describe("the splice engines", () => {
  it("insert and remove a member without touching other bytes", () => {
    const text = '{\r\n\t"a": 1, // keep\r\n\t"b": [1, 2]\r\n}\r\n';
    const doc = JsonText.open(text, true) as JsonText;
    doc.set(["c", "d"], { x: [1] });
    expect(doc.text.startsWith('{\r\n\t"a": 1, // keep\r\n\t"b": [1, 2],\r\n\t"c": {')).toBe(true);
    expect(JSON.parse(doc.text.replace("// keep", ""))).toMatchObject({ c: { d: { x: [1] } } });
    doc.remove(["c"]);
    expect(doc.text).toBe(text);
  });

  it("expands an empty object and collapses it again", () => {
    const doc = JsonText.open("{}", false) as JsonText;
    doc.set(["a"], 1);
    expect(doc.text).toBe('{\n  "a": 1\n}');
    doc.remove(["a"]);
    expect(doc.text).toBe("{}");
  });

  it("appends to a list and removes the element", () => {
    const doc = JsonText.open('{"allow": ["x"]}', false) as JsonText;
    doc.append(["allow"], "y");
    expect(doc.text).toBe('{"allow": ["x", "y"]}');
    doc.remove(["allow", 1]);
    expect(doc.text).toBe('{"allow": ["x"]}');
  });

  it("refuses a value on the way that is not an object", () => {
    const doc = JsonText.open('{"hooks": 1}', false) as JsonText;
    expect(() => doc.set(["hooks", "Stop"], [])).toThrow(SpliceError);
  });

  it("does not read what is not JSON, and reads comments only when asked", () => {
    expect(JsonText.open("{", false)).toBeNull();
    expect(JsonText.open("[]", false)).toBeNull();
    expect(JsonText.open("{/* c */}", false)).toBeNull();
    expect(JsonText.open("{/* c */}", true)).not.toBeNull();
    expect(JsonText.open('{"a":1,}', false)).toBeNull();
  });

  it("appends a TOML table after one blank line and removes it again", () => {
    for (const text of ["", "a = 1\n", "a = 1", "a = 1\n\n", "a = 1\r\n"]) {
      const edit = setTable(text, ["mcp_servers", "lemonade"], { command: "x", args: ["a"] });
      expect(edit?.changed).toBe(true);
      expect(edit?.text).toContain(
        "# Added by LEMON. Disconnect Codex in LEMON to remove it.\n".replace(
          /\n/g,
          text.includes("\r") ? "\r\n" : "\n",
        ),
      );
      expect(parseToml(edit?.text ?? "")).not.toBeNull();
      const back = removeTable(edit?.text ?? "", ["mcp_servers", "lemonade"]);
      expect(back.trimEnd()).toBe(text.trimEnd());
    }
  });

  it("replaces an existing table and remembers it", () => {
    const text = '[a]\nx = 1\n\n[mcp_servers.lemonade]\ncommand = "old"\n\n[b]\ny = 2\n';
    const edit = setTable(text, ["mcp_servers", "lemonade"], { command: "new" });
    expect(edit?.text).toBe(
      '[a]\nx = 1\n\n[mcp_servers.lemonade]\ncommand = "new"\n\n[b]\ny = 2\n',
    );
    expect(edit?.before).toBe('[mcp_servers.lemonade]\ncommand = "old"\n');
    expect(removeTable(edit?.text ?? "", ["mcp_servers", "lemonade"], edit?.before)).toBe(text);
    expect(() =>
      setTable("mcp_servers.lemonade.command = 'x'\n", ["mcp_servers", "lemonade"], {
        command: "y",
      }),
    ).toThrow(SpliceError);
  });

  it("validates TOML", () => {
    for (const bad of [
      "a = ",
      "a = 1\na = 2\n",
      "[a]\n[a]\n",
      "a = 'x\n",
      '"a" = "\\q"',
      "a b = 1",
      "[a\n",
      "x = 1 2",
    ]) {
      expect(parseToml(bad), bad).toBeNull();
    }
    for (const good of [
      "",
      "# c\n",
      'a."b c".d = 1\n',
      "a = [1,\n 2,\n]\n",
      "[[x]]\n[[x]]\n",
      "a = { b = 1 }\n",
      "t = 1979-05-27T07:32:00-08:00\n",
    ]) {
      expect(parseToml(good), good).not.toBeNull();
    }
  });
});
