// Connect then Disconnect restores every file byte for byte (docs/extension.md section 4.15:
// CN1 to CN5), and the splice engines under it.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { disk } from "../../test/memoryDisk";
import { OLD_HOST, Sandbox, genJsonFile, genTomlFile, rng, type Rng } from "./sandbox.test";
import { JsonText, SpliceError, parseTree, valueOf } from "./jsonc";
import { connectTool, disconnectTool } from "./run";
import { connectFiles, recordPath } from "./restore";
import { filesOf, type ToolId } from "./tools";
import { sha256 } from "./text";
import { parseToml, removeTable, setTable } from "./toml";

// CN1 and CN2 run 800 sandboxes on the memory disk; every other path, and so every other test of
// this file, stays on the real disk (extension/test/memoryDisk.ts).
vi.mock("node:fs", async (actual) => {
  const memory = await import("../../test/memoryDisk.js");
  return memory.memoryFs(memory.disk, await actual<typeof import("node:fs")>());
});
vi.mock("node:fs/promises", async (actual) => {
  const memory = await import("../../test/memoryDisk.js");
  return memory.memoryPromises(memory.disk, await actual<typeof import("node:fs/promises")>());
});

const TOOLS: ToolId[] = ["claude-code", "codex", "cursor"];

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
    if (line.startsWith("[")) lemon = line === "[mcp_servers.lemon]";
    if (!lemon && line.trim() !== "" && !line.startsWith("# Added by LEMON")) out.push(line);
  }
  return out;
}

/**
 * After Disconnect every file has the bytes it had before Connect. One that held entries of another
 * LEMON root has everything else it had, and none of those (section 4.14). Returns how many did.
 */
function expectBack(after: Map<string, string>, before: Map<string, string>, seed: string): number {
  expect([...after.keys()], seed).toEqual([...before.keys()]);
  let held = 0;
  for (const [key, bytes] of before) {
    const [was, is] = [bytes, after.get(key) ?? ""].map((b) => Buffer.from(b, "base64").toString());
    if (!was?.includes(OLD_HOST)) {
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
async function populate(sb: Sandbox, tool: ToolId, r: Rng): Promise<void> {
  if (r.chance(0.5)) {
    await sb.writeAsync(join(sb.ws, ".git", "HEAD"), "ref: refs/heads/main\n");
    if (r.chance(0.7))
      await sb.writeAsync(join(sb.ws, ".git", "info", "exclude"), "# comment\n*.log\n");
  }
  for (const spec of filesOf(tool, sb.plan())) {
    if (!r.chance(0.7)) continue;
    if (spec.name === "config.toml") {
      await sb.writeAsync(spec.path, genTomlFile(r, { servers: true }));
    } else if (spec.name === "SKILL.md" || spec.name === "lemon.mdc" || spec.name === "AGENTS.md") {
      await sb.writeAsync(spec.path, r.chance(0.5) ? "my own notes\r\nline 2" : "");
    } else if (spec.name === "exclude") {
      await sb.writeAsync(spec.path, r.pick(["", "*.log", "# x\r\n*.tmp\r\n", "a\n\nb\n"]));
    } else if (spec.name === ".claude.json") {
      const key = r.pick([sb.ws, sb.ws.replace(/\\/g, "/"), sb.ws.toUpperCase(), "/other/project"]);
      const members = r.chance(0.7)
        ? {
            projects: {
              [key]: {
                allowedTools: [],
                mcpServers: r.chance(0.3) ? { other: { command: "x" } } : {},
              },
            },
          }
        : r.chance(0.04)
          ? { projects: "oops" }
          : undefined;
      await sb.writeAsync(spec.path, genJsonFile(r, { comments: false, members }));
    } else if (spec.name === "cli-config.json") {
      const members = r.chance(0.8)
        ? { permissions: { allow: ["Shell(ls)", "Read(**)"], deny: [] } }
        : undefined;
      await sb.writeAsync(spec.path, genJsonFile(r, { comments: false, members }));
    } else if (spec.name === "mcp.json") {
      const members = r.chance(0.7) ? { mcpServers: { other: { command: "o" } } } : undefined;
      await sb.writeAsync(spec.path, genJsonFile(r, { comments: false, members }));
    } else {
      const bad = r.chance(0.03) ? { hooks: "oops" } : undefined;
      await sb.writeAsync(
        spec.path,
        genJsonFile(r, {
          comments: spec.name === "settings.local.json",
          hooks: tool,
          members: bad,
        }),
      );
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
        const tool = TOOLS[seed % 3] as ToolId;
        await populate(sb, tool, r);
        const before = await sb.snapshotAsync();
        const first = await connectTool(tool, sb.plan());
        if (!first.ok) {
          expect(await sb.snapshotAsync(), `seed ${seed}`).toEqual(before);
          expect(existsSync(join(sb.root, "connect")), `seed ${seed}`).toBe(false);
          return "refused";
        }
        const mid = await sb.snapshotAsync();
        expect(mid, `seed ${seed}`).not.toEqual(before);
        // CN4 on the way: a second Connect changes nothing.
        const second = await connectTool(tool, sb.plan());
        expect(second, `seed ${seed}`).toEqual({ ok: true, changed: [] });
        expect(await sb.snapshotAsync(), `seed ${seed}`).toEqual(mid);
        const out = await disconnectTool(tool, sb.plan());
        expect(out.failed, `seed ${seed}`).toBeUndefined();
        expect(out.notes, `seed ${seed}`).toEqual([]);
        held += expectBack(await sb.snapshotAsync(), before, `seed ${seed}`);
        return "connected";
      } finally {
        await sb.disposeAsync();
      }
    });
    expect(results.filter((r) => r === "connected").length).toBeGreaterThan(400);
    expect(results.filter((r) => r === "refused").length).toBeGreaterThan(0);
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
        const c = await connectTool("codex", sb.plan());
        expect(c.ok, `seed ${seed}`).toBe(true);
        const now = parseToml(sb.read(file));
        expect(now, `seed ${seed}`).not.toBeNull();
        const lemon = now?.tables.find((t) => t.path.join(".") === "mcp_servers.lemon");
        expect(lemon?.values.tool_timeout_sec, `seed ${seed}`).toBe(86400);
        expect(lemon?.values.startup_timeout_sec).toBe(10);
        expect(lemon?.values.args).toEqual(["mcp", "--root", sb.root.replace(/\\/g, "/")]);
        await disconnectTool("codex", sb.plan());
        held += expectBack(await sb.snapshotAsync(), before, `seed ${seed}`);
      } finally {
        await sb.disposeAsync();
      }
    });
    expect(held).toBeGreaterThan(20);
  }, 120_000);
});

describe("CN3: another program changes a file after Connect", () => {
  it("keeps the other key, returns LEMON's members to their before values, names the file", async () => {
    const sb = new Sandbox();
    try {
      const settings = sb.write(
        join(sb.ws, ".claude", "settings.local.json"),
        '{\n  "model": "x",\n  "hooks": {\n    "Stop": [{ "hooks": [{ "type": "command", "command": "mine" }] }]\n  }\n}\n',
      );
      const claudeJson = sb.write(
        join(sb.home, ".claude.json"),
        JSON.stringify(
          { projects: { [sb.ws]: { mcpServers: { lemon: { command: "old", args: [] } } } } },
          null,
          2,
        ) + "\n",
      );
      expect((await connectTool("claude-code", sb.plan())).ok).toBe(true);
      // "Another program" adds a key to each file.
      sb.write(
        settings,
        sb.read(settings).replace('"model": "x"', '"model": "x",\n  "theme": "dark"'),
      );
      sb.write(
        claudeJson,
        sb.read(claudeJson).replace('"projects"', '"numStartups": 7,\n  "projects"'),
      );
      const out = await disconnectTool("claude-code", sb.plan());
      expect(out.notes).toEqual([
        { file: "settings.local.json", kind: "removed" },
        { file: ".claude.json", kind: "removed" },
      ]);
      const left = JSON.parse(sb.read(settings));
      expect(left.theme).toBe("dark");
      expect(left.hooks).toEqual({ Stop: [{ hooks: [{ type: "command", command: "mine" }] }] });
      const json = JSON.parse(sb.read(claudeJson));
      expect(json.numStartups).toBe(7);
      expect(json.projects[sb.ws].mcpServers.lemon).toEqual({ command: "old", args: [] });
    } finally {
      sb.dispose();
    }
  });
});

describe("CN4: Connect twice", () => {
  it("keeps the first record's before, and the second run leaves the file alone", async () => {
    const sb = new Sandbox();
    try {
      const file = sb.write(join(sb.home, ".cursor", "mcp.json"), '{\r\n\t"mcpServers": {}\r\n}');
      const original = sb.read(file);
      await connectTool("cursor", sb.plan({ workspace: undefined }));
      const after = sb.read(file);
      const spec = filesOf("cursor", sb.plan({ workspace: undefined })).find(
        (s) => s.name === "mcp.json",
      );
      const record = JSON.parse(sb.read(recordPath({ root: sb.root, tool: "cursor" }, file)));
      expect(Buffer.from(record.before, "base64").toString("utf8")).toBe(original);
      await connectTool("cursor", sb.plan({ workspace: undefined }));
      expect(sb.read(file)).toBe(after);
      const again = JSON.parse(sb.read(recordPath({ root: sb.root, tool: "cursor" }, file)));
      expect(again).toEqual(record);
      expect(spec?.path).toBe(file);
      // A value that changed since is rewritten, and the record still holds the first before.
      sb.write(file, after.replace("lemon-host", "elsewhere"));
      await connectTool("cursor", sb.plan({ workspace: undefined }));
      const third = JSON.parse(sb.read(recordPath({ root: sb.root, tool: "cursor" }, file)));
      expect(third.before).toBe(record.before);
      await disconnectTool("cursor", sb.plan({ workspace: undefined }));
      // The file was changed after Connect, so the members are spliced back, not the bytes.
      expect(JSON.parse(sb.read(file))).toEqual({ mcpServers: {} });
    } finally {
      sb.dispose();
    }
  });
});

describe("CN13: a person's entry between two Connects", () => {
  const plus = (name: string) => (text: string) => text.replace("{", `{\n  "${name}": true,`);
  const line = (name: string) => (text: string) => `${text}/${name}\n`;
  const files: {
    name: string;
    tool: ToolId;
    path: (sb: Sandbox) => string;
    original: string;
    adds: (name: string) => (text: string) => string;
  }[] = [
    {
      name: ".cursor/mcp.json",
      tool: "cursor",
      path: (sb) => join(sb.home, ".cursor", "mcp.json"),
      original: '{\n  "theme": "dark"\n}\n',
      adds: plus,
    },
    {
      name: ".git/info/exclude",
      tool: "cursor",
      path: (sb) => join(sb.ws, ".git", "info", "exclude"),
      original: "# mine\n*.log\n",
      adds: line,
    },
    {
      name: ".claude/settings.local.json",
      tool: "claude-code",
      // One file for the checkout; on Windows each folder has its own (section 4.2).
      path: (sb) =>
        join(
          sb.ws,
          ...(process.platform === "win32" ? ["app"] : []),
          ".claude",
          "settings.local.json",
        ),
      original: '{\n  "theme": "dark"\n}\n',
      adds: plus,
    },
    {
      name: ".codex/hooks.json",
      tool: "codex",
      path: (sb) => join(sb.codexHome, "hooks.json"),
      original: '{\n  "theme": "dark"\n}\n',
      adds: plus,
    },
  ];
  // What the second Connect has to write anew: values an earlier LEMON wrote, a changed root (which
  // has records of its own), or, for the exclude file, the line of a second folder.
  const agains = ["an earlier LEMON", "a changed root"] as const;

  it.each(
    files.flatMap((file) =>
      agains.flatMap((again) =>
        [file.original, null].flatMap((original) =>
          [false, true].map((later) => ({
            ...file,
            again,
            original,
            existed: original !== null,
            later,
          })),
        ),
      ),
    ),
  )(
    "stays in $name, connected again after $again (existed: $existed, another after: $later)",
    async ({ tool, path, original, adds, again, later }) => {
      const sb = new Sandbox();
      try {
        const file = path(sb);
        sb.write(join(sb.ws, ".git", "HEAD"), "ref: refs/heads/main\n");
        for (const folder of ["app", "web"]) sb.write(join(sb.ws, folder, "a.ts"), "");
        if (original !== null) sb.write(file, original);
        const app = sb.plan({ workspace: join(sb.ws, "app") });
        const older = { ...app, root: join(sb.base, "older root") };
        const first = await (again === "a changed root"
          ? connectTool(tool, older)
          : connectFiles({ root: sb.root, tool }, filesOf(tool, older)));
        expect(first.ok).toBe(true);
        sb.write(file, adds("first")(sb.read(file)));
        const now = file.endsWith("exclude") ? sb.plan({ workspace: join(sb.ws, "web") }) : app;
        const second = await connectTool(tool, now);
        expect(second.ok && second.changed).toContain(file.split(/[\\/]/).at(-1));
        if (later) sb.write(file, adds("second")(sb.read(file)));
        const out = await disconnectTool(tool, now);
        expect(out.failed).toBeUndefined();
        const names = later ? ["first", "second"] : ["first"];
        if (file.endsWith("exclude")) {
          const lines = sb.read(file).split("\n");
          for (const name of names) expect(lines).toContain(`/${name}`);
          expect(sb.read(file).startsWith(original ?? "")).toBe(true);
          if (again === "an earlier LEMON") expect(sb.read(file)).not.toContain("lemon.mdc");
          return;
        }
        const left = JSON.parse(sb.read(file)) as Record<string, unknown>;
        for (const name of names) expect(left[name]).toBe(true);
        if (original !== null) expect(left.theme).toBe("dark");
        // LEMON's own entries are gone, and nothing empty is left of them.
        if (again === "an earlier LEMON")
          expect(Object.keys(left).sort()).toEqual(
            [...names, ...(original === null ? [] : ["theme"])].sort(),
          );
      } finally {
        sb.dispose();
      }
    },
  );

  it("still gives the bytes back when only LEMON wrote between the two", async () => {
    const sb = new Sandbox();
    try {
      const file = sb.write(join(sb.home, ".cursor", "mcp.json"), '{\r\n\t"mcpServers": {}\r\n}');
      const rule = join(sb.ws, ".cursor", "rules", "lemon.mdc");
      const before = sb.snapshot();
      const older = sb.plan({ root: join(sb.base, "older root") });
      await connectFiles({ root: sb.root, tool: "cursor" }, filesOf("cursor", older));
      // A file only LEMON writes is LEMON's again after Connect, whoever changed it before.
      sb.write(rule, "changed\n");
      await connectTool("cursor", sb.plan());
      expect((await disconnectTool("cursor", sb.plan())).notes).toEqual([]);
      expect(sb.read(file)).toBe('{\r\n\t"mcpServers": {}\r\n}');
      expect(sb.snapshot()).toEqual(before);
    } finally {
      sb.dispose();
    }
  });
});

describe("CN16: what the host reads of Connect's writes", () => {
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;

  it("names the bytes of every write, of Connect and of Disconnect", () =>
    withSandbox(async (sb) => {
      const file = sb.write(join(sb.ws, ".claude", "settings.local.json"), '{\n  "a": 1\n}\n');
      const record = recordPath({ root: sb.root, tool: "claude-code" }, file);
      const trace = join(sb.root, "connect", "removed", basename(record));
      await connectTool("claude-code", sb.plan());
      const first = sha256(sb.read(file));
      expect(read(record)).toMatchObject({ path: file, afterSha256: first, wroteSha256: first });
      // The person changes the file, then LEMON's entries are written anew.
      sb.write(
        file,
        sb.read(file).replace('"a": 1', '"a": 2').replaceAll("lemon root", "elsewhere"),
      );
      await connectTool("claude-code", sb.plan());
      const now = sha256(sb.read(file));
      expect(now).not.toBe(first);
      expect(read(record)).toMatchObject({ afterSha256: first, wroteSha256: now });
      expect(existsSync(trace)).toBe(false);
      const out = await disconnectTool("claude-code", sb.plan());
      expect(out.notes).toContainEqual({ file: "settings.local.json", kind: "removed" });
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
      await connectTool("claude-code", sb.plan());
      expect(existsSync(trace)).toBe(false);
      await disconnectTool("claude-code", sb.plan());
      expect(sha256(sb.read(file))).toBe(left);
      expect(read(trace).afterSha256).toBe(left);
    }));
});

describe("CN15: the entries of another LEMON root", () => {
  /** Files of the person, one of each kind, beside those that do not exist. */
  const mine: Record<ToolId, (sb: Sandbox) => [string, string][]> = {
    "claude-code": (sb) => [
      [join(sb.ws, ".claude", "settings.local.json"), '{\n  "env": { "A": "1" }\n}\n'],
      [join(sb.home, ".claude.json"), '{ "numStartups": 3 }\n'],
    ],
    codex: (sb) => [
      [join(sb.codexHome, "hooks.json"), '{ "hooks": { "Stop": [{ "hooks": [] }] } }'],
      [join(sb.codexHome, "config.toml"), 'model = "x"\n\n[mcp_servers.other]\ncommand = "o"\n'],
    ],
    cursor: (sb) => [
      [
        join(sb.home, ".cursor", "hooks.json"),
        '{ "version": 1, "hooks": { "stop": [{ "command": "mine" }] } }\n',
      ],
      [join(sb.home, ".cursor", "mcp.json"), '{ "mcpServers": { "other": { "command": "o" } } }'],
      [join(sb.ws, ".git", "info", "exclude"), "*.log\n"],
    ],
  };
  const setUp = (sb: Sandbox, tool: ToolId) => {
    sb.write(join(sb.ws, ".git", "HEAD"), "ref: refs/heads/main\n");
    return mine[tool](sb).map(([path, text]) => [sb.write(path, text), text] as const);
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
        const older = sb.plan({ root: join(sb.base, "older root") });
        expect((await connectTool(tool, older)).ok).toBe(true);
        expect((await connectTool(tool, sb.plan())).ok).toBe(true);
        const out = await disconnectTool(tool, sb.plan());
        expect([out.failed, out.notes]).toEqual([undefined, []]);
        expectClean(sb, files);
      }),
  );

  it.each(TOOLS)("the same for %s after the person changed the files in between", (tool) =>
    withSandbox(async (sb) => {
      const files = setUp(sb, tool);
      await connectTool(tool, sb.plan({ root: join(sb.base, "older root") }));
      await connectTool(tool, sb.plan());
      for (const [path] of files) sb.write(path, sb.read(path) + "\n");
      expect((await disconnectTool(tool, sb.plan())).failed).toBeUndefined();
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
        const plan = sb.plan();
        await connectTool(tool, sb.plan({ root: join(sb.base, "older root") }));
        const held = files.map(([path]) => sb.read(path));
        await connectTool(tool, plan);
        for (const [at, [path]] of files.entries()) {
          const file = recordPath({ root: sb.root, tool }, path);
          if (!existsSync(file)) continue;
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
        expect((await disconnectTool(tool, plan)).failed).toBeUndefined();
        expectClean(sb, files);
      }),
  );
});

describe("CN5: an invalid file", () => {
  it("is refused with the sentence, nothing is written and no record exists", async () => {
    const sb = new Sandbox();
    try {
      sb.write(join(sb.codexHome, "hooks.json"), '{ "hooks": ');
      sb.write(join(sb.codexHome, "config.toml"), "a = 1\n");
      const before = sb.snapshot();
      const out = await connectTool("codex", sb.plan());
      expect(out).toEqual({
        ok: false,
        file: "hooks.json",
        path: join(sb.codexHome, "hooks.json"),
        why: "unreadable",
        message: "LEMON could not read hooks.json. Fix it, then connect again.",
      });
      expect(sb.snapshot()).toEqual(before);
      expect(existsSync(join(sb.root, "connect"))).toBe(false);
      // The same for TOML.
      sb.write(join(sb.codexHome, "hooks.json"), "{}\n");
      sb.write(join(sb.codexHome, "config.toml"), "a = = 1\n");
      const toml = await connectTool("codex", sb.plan());
      expect(toml).toMatchObject({ ok: false, file: "config.toml" });
      expect(readdirSync(sb.codexHome).sort()).toEqual(["config.toml", "hooks.json"]);
    } finally {
      sb.dispose();
    }
  });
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
      const edit = setTable(text, ["mcp_servers", "lemon"], { command: "x", args: ["a"] });
      expect(edit?.changed).toBe(true);
      expect(edit?.text).toContain(
        "# Added by LEMON. Disconnect Codex in LEMON to remove it.\n".replace(
          /\n/g,
          text.includes("\r") ? "\r\n" : "\n",
        ),
      );
      expect(parseToml(edit?.text ?? "")).not.toBeNull();
      const back = removeTable(edit?.text ?? "", ["mcp_servers", "lemon"]);
      expect(back.trimEnd()).toBe(text.trimEnd());
    }
  });

  it("replaces an existing table and remembers it", () => {
    const text = '[a]\nx = 1\n\n[mcp_servers.lemon]\ncommand = "old"\n\n[b]\ny = 2\n';
    const edit = setTable(text, ["mcp_servers", "lemon"], { command: "new" });
    expect(edit?.text).toBe('[a]\nx = 1\n\n[mcp_servers.lemon]\ncommand = "new"\n\n[b]\ny = 2\n');
    expect(edit?.before).toBe('[mcp_servers.lemon]\ncommand = "old"\n');
    expect(removeTable(edit?.text ?? "", ["mcp_servers", "lemon"], edit?.before)).toBe(text);
    expect(() =>
      setTable("mcp_servers.lemon.command = 'x'\n", ["mcp_servers", "lemon"], { command: "y" }),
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
