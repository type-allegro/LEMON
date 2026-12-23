// CN1 on the real disk: Connect and Disconnect keep the links and the modes of the person's files,
// and refuse a file they cannot change before they change any (docs/extension.md section 4.14).
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test";
import { recordPath, refusalText, type Trouble } from "./restore";
import { connectTool, disconnectTool } from "./run";
import { filesOf, type ToolId } from "./tools";

const TOOLS: ToolId[] = ["claude-code", "codex", "cursor"];
const mode = (path: string) => (statSync(path).mode & 0o7777).toString(8);
/** Windows needs a right of its own for links and has no modes. */
const posix = process.platform !== "win32";
/** A read-only file stops nobody who is root. */
const person = posix && process.getuid?.() !== 0;

/** Runs `check` in a sandbox that is removed at the end, also when it holds read-only folders. */
async function sandbox(check: (sb: Sandbox) => Promise<void>): Promise<void> {
  const sb = new Sandbox();
  try {
    await check(sb);
  } finally {
    for (const dir of [sb.home, join(sb.home, "dotfiles")])
      if (existsSync(dir)) chmodSync(dir, 0o755);
    sb.dispose();
  }
}

/** Every path below the sandbox that a write leaves when it does not end. */
const leftovers = (sb: Sandbox) =>
  (readdirSync(sb.base, { recursive: true }) as string[]).filter((name) => name.endsWith(".tmp"));

describe.runIf(posix)("CN1: links", () => {
  it.each(TOOLS)("keeps every linked file of %s a link, and changes the file it leads to", (tool) =>
    sandbox(async (sb) => {
      // Dotfiles in a folder of their own, each linked from its place in the home.
      const files = filesOf(tool, sb.plan()).filter((s) => /\.(json|toml)$/.test(s.name));
      expect(files.length).toBeGreaterThan(1);
      const links = files.map(({ path, name }, i) => {
        const target = sb.write(
          join(sb.base, "dotfiles", `${i} ${name}`),
          name.endsWith(".toml") ? "a = 1\n" : '{\n\t"mine": true\n}',
        );
        mkdirSync(dirname(path), { recursive: true });
        // Absolute and relative links alike.
        const to = i % 2 ? target : relative(dirname(path), target);
        symlinkSync(to, path);
        return { path, target, to, bytes: sb.read(target) };
      });
      const before = sb.snapshot();
      expect((await connectTool(tool, sb.plan())).ok).toBe(true);
      for (const { path, target, to, bytes } of links) {
        expect(lstatSync(path).isSymbolicLink(), path).toBe(true);
        expect(readlinkSync(path)).toBe(to);
        expect(lstatSync(target).isFile()).toBe(true);
        expect(sb.read(target)).not.toBe(bytes);
        expect(sb.read(target)).toContain("lemon");
      }
      expect(await connectTool(tool, sb.plan())).toEqual({ ok: true, changed: [] });
      expect((await disconnectTool(tool, sb.plan())).notes).toEqual([]);
      for (const { path, target, to, bytes } of links) {
        expect(readlinkSync(path)).toBe(to);
        expect(sb.read(target)).toBe(bytes);
      }
      expect(sb.snapshot()).toEqual(before);
      expect(leftovers(sb)).toEqual([]);
    }),
  );

  it("keeps a link whose folder is a link too", () =>
    sandbox(async (sb) => {
      // ~/.cursor is a link to a folder, and mcp.json in it one that goes up from where it really is.
      const real = join(sb.base, "dotfiles", "deep", "cursor");
      mkdirSync(real, { recursive: true });
      symlinkSync(real, join(sb.home, ".cursor"));
      const target = sb.write(join(sb.base, "dotfiles", "mcp.json"), "{}\n");
      symlinkSync("../../mcp.json", join(real, "mcp.json"));
      expect((await connectTool("cursor", sb.plan())).ok).toBe(true);
      expect(JSON.parse(sb.read(target)).mcpServers.lemon).toBeDefined();
      expect((await disconnectTool("cursor", sb.plan())).failed).toBeUndefined();
      expect(sb.read(target)).toBe("{}\n");
      expect(readlinkSync(join(real, "mcp.json"))).toBe("../../mcp.json");
      expect(readlinkSync(join(sb.home, ".cursor"))).toBe(real);
    }));

  it("does not remove a link that took the place of the file Connect created", () =>
    sandbox(async (sb) => {
      const file = join(sb.home, ".cursor", "mcp.json");
      await connectTool("cursor", sb.plan());
      const target = sb.write(join(sb.base, "dotfiles", "mcp.json"), sb.read(file));
      const { rmSync } = await import("node:fs");
      rmSync(file);
      symlinkSync(target, file);
      const out = await disconnectTool("cursor", sb.plan());
      expect(out.failed).toBeUndefined();
      expect(readlinkSync(file)).toBe(target);
      expect(sb.read(target)).not.toContain("lemon");
    }));
});

describe.runIf(posix)("CN1: modes", () => {
  it.each(["600", "640", "644", "664", "755"])("a file of mode %s keeps it", (was) =>
    sandbox(async (sb) => {
      const file = sb.write(join(sb.home, ".claude.json"), '{ "oauthAccount": { "id": "a" } }\n');
      const linked = sb.write(join(sb.base, "dotfiles", "settings.json"), "{}");
      const settings = join(sb.ws, ".claude", "settings.local.json");
      mkdirSync(dirname(settings));
      symlinkSync(linked, settings);
      for (const path of [file, linked]) chmodSync(path, Number.parseInt(was, 8));
      await connectTool("claude-code", sb.plan());
      expect([mode(file), mode(linked)]).toEqual([was, was]);
      await disconnectTool("claude-code", sb.plan());
      expect([mode(file), mode(linked)]).toEqual([was, was]);
      expect(sb.read(file)).toBe('{ "oauthAccount": { "id": "a" } }\n');
    }),
  );

  it("nobody else can read a backup, or the account file that Connect creates", () =>
    sandbox(async (sb) => {
      const settings = sb.write(join(sb.ws, ".claude", "settings.local.json"), '{ "env": {} }');
      chmodSync(settings, 0o600);
      const old = process.umask(0o022);
      try {
        await connectTool("claude-code", sb.plan());
      } finally {
        process.umask(old);
      }
      expect(mode(join(sb.home, ".claude.json"))).toBe("600");
      const records = join(sb.root, "connect", "claude-code");
      expect(readdirSync(records).length).toBeGreaterThan(1);
      for (const name of readdirSync(records)) expect(mode(join(records, name)), name).toBe("600");
      // One that an earlier version left at 0644 becomes private with the next Connect.
      const record = recordPath({ root: sb.root, tool: "claude-code" }, settings);
      chmodSync(record, 0o644);
      expect(await connectTool("claude-code", sb.plan())).toEqual({ ok: true, changed: [] });
      expect(mode(record)).toBe("600");
    }));
});

describe("CN1: the sentences of a refusal", () => {
  const catalog = (language: string) =>
    JSON.parse(
      readFileSync(
        join(process.cwd(), "extension", "l10n", "src", `connect.${language}.json`),
        "utf8",
      ),
    ) as Record<string, string>;
  const [en, ko] = [catalog("en"), catalog("ko")];
  const whys: Trouble[] = ["nowhere", "chain", "readOnly", "folder", "notWritten"];

  it.each(whys)("%s is said in both languages, for Connect and for Disconnect", (why) => {
    const text = en[`connect.refused.${why}`] ?? "";
    const said = refusalText({ file: "a.json", path: "/a.json", why, code: "EIO" });
    expect(text.replace("{file}", "a.json").replace("{code}", "EIO")).toBe(said);
    for (const key of [`connect.refused.${why}`, `connect.refusedDisconnect.${why}`])
      expect(
        [en[key], ko[key]].every((sentence) => sentence?.includes("{file")),
        key,
      ).toBe(true);
    expect(ko[`connect.refused.${why}`]).toMatch(/[가-힣]/);
  });
});

describe("CN1: a file that cannot be changed", () => {
  /** `make` puts the trouble at ~/.cursor/mcp.json, the second file of Cursor. */
  const cases: { why: Trouble; when: boolean; make: (sb: Sandbox, file: string) => void }[] = [
    {
      why: "nowhere",
      when: posix,
      make: (sb, file) => symlinkSync(join(sb.base, "gone", "mcp.json"), file),
    },
    {
      why: "chain",
      when: posix,
      make: (sb, file) => {
        const target = sb.write(join(sb.base, "dotfiles", "mcp.json"), "{}");
        symlinkSync(target, join(sb.base, "dotfiles", "middle"));
        symlinkSync(join(sb.base, "dotfiles", "middle"), file);
      },
    },
    {
      why: "readOnly",
      when: true,
      make: (sb, file) => chmodSync(sb.write(file, "{}"), 0o444),
    },
    {
      // Only the folder of the file itself counts, which a link can take elsewhere.
      why: "folder",
      when: person,
      make: (sb, file) => {
        const target = sb.write(join(sb.home, "dotfiles", "mcp.json"), "{}");
        symlinkSync(target, file);
        chmodSync(dirname(target), 0o555);
      },
    },
    { why: "unreadable", when: true, make: (_sb, file) => mkdirSync(file) },
  ];
  const about = cases.filter((c) => c.when);

  it.each(about)("Connect says $why and changes nothing", ({ why, make }) =>
    sandbox(async (sb) => {
      const file = join(sb.home, ".cursor", "mcp.json");
      sb.write(join(sb.home, ".cursor", "hooks.json"), '{ "version": 1 }');
      make(sb, file);
      const look = () => [sb.read(join(sb.home, ".cursor", "hooks.json")), lstatSync(file).ino];
      const before = look();
      const out = await connectTool("cursor", sb.plan());
      expect(out).toMatchObject({ ok: false, file: "mcp.json", path: file, why });
      expect(!out.ok && out.message).toBe(refusalText({ file: "mcp.json", path: file, why }));
      expect(look()).toEqual(before);
      expect(existsSync(join(sb.ws, ".cursor"))).toBe(false);
      expect(existsSync(join(sb.root, "connect"))).toBe(false);
      expect(leftovers(sb)).toEqual([]);
    }),
  );

  it.each(about)("Disconnect says $why and changes nothing", ({ why, make }) =>
    sandbox(async (sb) => {
      const { rmSync } = await import("node:fs");
      await connectTool("cursor", sb.plan());
      const file = join(sb.home, ".cursor", "mcp.json");
      const hooks = join(sb.home, ".cursor", "hooks.json");
      const record = recordPath({ root: sb.root, tool: "cursor" }, file);
      rmSync(file);
      make(sb, file);
      const before = [sb.read(hooks), sb.read(record)];
      const out = await disconnectTool("cursor", sb.plan());
      // A file without an entry of LEMON needs no change, so it may be read-only.
      if (why === "readOnly" || why === "folder") {
        expect(out.failed).toBeUndefined();
        return;
      }
      expect(out).toEqual({
        changed: [],
        notes: [],
        failed: { file: "mcp.json", path: file, why },
      });
      expect([sb.read(hooks), sb.read(record)]).toEqual(before);
    }),
  );

  it.runIf(posix)("Disconnect says that a connected file is read-only and changes nothing", () =>
    sandbox(async (sb) => {
      await connectTool("cursor", sb.plan());
      const file = join(sb.home, ".cursor", "mcp.json");
      chmodSync(file, 0o444);
      const before = sb.snapshot();
      const out = await disconnectTool("cursor", sb.plan());
      expect(out.failed).toMatchObject({ file: "mcp.json", why: "readOnly" });
      expect(sb.snapshot()).toEqual(before);
      chmodSync(file, 0o644);
      expect((await disconnectTool("cursor", sb.plan())).failed).toBeUndefined();
      expect(existsSync(file)).toBe(false);
    }),
  );

  it("a write that fails half way takes back what Connect wrote before it", () =>
    sandbox(async (sb) => {
      sb.write(join(sb.home, ".cursor", "hooks.json"), '{ "version": 1 }');
      const file = sb.write(join(sb.home, ".cursor", "mcp.json"), "{}");
      const before = sb.snapshot();
      // Something is where the new file is written first, and it is no file.
      const block = `${file}.${process.pid}.tmp`;
      mkdirSync(block);
      const out = await connectTool("cursor", sb.plan());
      expect(out).toMatchObject({ ok: false, file: "mcp.json", why: "notWritten" });
      expect(!out.ok && out.message).toMatch(/^LEMON changed nothing: mcp\.json could not be /);
      const { rmdirSync } = await import("node:fs");
      rmdirSync(block);
      expect(sb.snapshot()).toEqual(before);
      expect(readdirSync(join(sb.root, "connect", "cursor"))).toEqual([]);
      // And it can be connected once the obstacle is gone.
      expect((await connectTool("cursor", sb.plan())).ok).toBe(true);
      await disconnectTool("cursor", sb.plan());
      expect(sb.snapshot()).toEqual(before);
    }));
});
