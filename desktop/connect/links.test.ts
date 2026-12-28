// On the real disk: Connect and Disconnect keep the links and the modes of the person's files, and
// a file they cannot change is named and leaves the others done (docs/desktop.md section 4.3).
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  rmSync,
  rmdirSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Sandbox, TOOLS } from "./sandbox.test.ts";
import { readBytes, recordPath, type Trouble } from "./restore.ts";

const mode = (path: string) => (statSync(path).mode & 0o7777).toString(8);
/** Windows has no modes. */
const posix = process.platform !== "win32";
/** Windows needs a right of its own for a link to a file. */
const links = (() => {
  const sb = new Sandbox();
  try {
    symlinkSync(sb.write(join(sb.home, "a"), ""), join(sb.home, "b"));
    return true;
  } catch {
    return false;
  } finally {
    sb.dispose();
  }
})();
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

describe("CN1: links", () => {
  beforeEach(({ skip }) => skip(!links, "this Windows makes no links to files"));

  it.each(TOOLS)("keeps every linked file of %s a link, and changes the file it leads to", (tool) =>
    sandbox(async (sb) => {
      // Dotfiles in a folder of their own, each linked from its place in the home.
      const files = sb.files(tool).filter(({ path }) => /\.(json|toml)$/.test(path));
      expect(files.length).toBeGreaterThan(1);
      const links = files.map(({ path }, i) => {
        const name = basename(path);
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
      expect((await sb.connect(tool)).failed).toEqual([]);
      for (const { path, target, to, bytes } of links) {
        expect(lstatSync(path).isSymbolicLink(), path).toBe(true);
        expect(readlinkSync(path)).toBe(to);
        expect(lstatSync(target).isFile()).toBe(true);
        expect(sb.read(target)).not.toBe(bytes);
        expect(sb.read(target)).toContain("lemon");
      }
      expect(await sb.connect(tool)).toEqual({ changed: [], failed: [] });
      expect((await sb.disconnect(tool)).failed).toEqual([]);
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
      const up = join("..", "..", "mcp.json");
      symlinkSync(up, join(real, "mcp.json"));
      expect((await sb.connect("cursor")).failed).toEqual([]);
      expect(JSON.parse(sb.read(target)).mcpServers.lemonade).toBeDefined();
      expect((await sb.disconnect("cursor")).failed).toEqual([]);
      expect(sb.read(target)).toBe("{}\n");
      expect(readlinkSync(join(real, "mcp.json"))).toBe(up);
      expect(lstatSync(join(sb.home, ".cursor")).isSymbolicLink()).toBe(true);
    }));

  it("does not remove a link that took the place of the file Connect created", () =>
    sandbox(async (sb) => {
      const file = join(sb.home, ".cursor", "mcp.json");
      await sb.connect("cursor");
      const target = sb.write(join(sb.base, "dotfiles", "mcp.json"), sb.read(file));
      rmSync(file);
      symlinkSync(target, file);
      expect((await sb.disconnect("cursor")).failed).toEqual([]);
      expect(readlinkSync(file)).toBe(target);
      expect(sb.read(target)).not.toContain("lemon");
    }));
});

describe("CN1: modes", () => {
  beforeEach(({ skip }) => skip(!posix, "Windows has no modes"));

  it.each(["600", "640", "644", "664", "755"])("a file of mode %s keeps it", (was) =>
    sandbox(async (sb) => {
      const file = sb.write(join(sb.home, ".claude.json"), '{ "oauthAccount": { "id": "a" } }\n');
      const linked = sb.write(join(sb.base, "dotfiles", "settings.json"), "{}");
      const settings = sb.file("claude-code", "settings.json");
      mkdirSync(dirname(settings));
      symlinkSync(linked, settings);
      for (const path of [file, linked]) chmodSync(path, Number.parseInt(was, 8));
      await sb.connect("claude-code");
      expect([mode(file), mode(linked)]).toEqual([was, was]);
      await sb.disconnect("claude-code");
      expect([mode(file), mode(linked)]).toEqual([was, was]);
      expect(sb.read(file)).toBe('{ "oauthAccount": { "id": "a" } }\n');
    }),
  );

  it("nobody else can read a backup, or the account file that Connect creates", () =>
    sandbox(async (sb) => {
      const settings = sb.write(sb.file("claude-code", "settings.json"), '{ "env": {} }');
      chmodSync(settings, 0o600);
      const old = process.umask(0o022);
      try {
        await sb.connect("claude-code");
      } finally {
        process.umask(old);
      }
      expect(mode(join(sb.home, ".claude.json"))).toBe("600");
      const records = join(sb.root, "connect", "claude-code");
      // A hook that notes something there refuses a folder that is open to others.
      expect([mode(dirname(records)), mode(records)]).toEqual(["700", "700"]);
      expect(readdirSync(records).length).toBeGreaterThan(1);
      for (const name of readdirSync(records)) expect(mode(join(records, name)), name).toBe("600");
      // One that an earlier version left at 0644 becomes private with the next Connect.
      const record = recordPath(sb.ctx("claude-code"), settings);
      chmodSync(record, 0o644);
      expect(await sb.connect("claude-code")).toEqual({ changed: [], failed: [] });
      expect(mode(record)).toBe("600");
    }));
});

describe("CN1: a file that cannot be changed", () => {
  /** `make` puts the trouble at ~/.cursor/mcp.json, the second file of Cursor. */
  const cases: { why: Trouble; when: boolean; make: (sb: Sandbox, file: string) => void }[] = [
    {
      why: "nowhere",
      when: links,
      make: (sb, file) => symlinkSync(join(sb.base, "gone", "mcp.json"), file),
    },
    {
      why: "chain",
      when: links,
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
      // Windows lets a person write into a read-only folder.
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

  it.each(about)("Connect says $why, leaves it, and does the other files", ({ why, make }) =>
    sandbox(async (sb) => {
      const file = sb.file("cursor", "mcp.json");
      const hooks = sb.write(sb.file("cursor", "hooks.json"), '{ "version": 1 }');
      make(sb, file);
      const look = async () => [
        lstatSync(file).ino,
        await readBytes(file).catch((error: NodeJS.ErrnoException) => error.code),
      ];
      const before = await look();
      const out = await sb.connect("cursor");
      expect(out.failed).toEqual([{ path: file, why }]);
      expect(out.changed).toHaveLength(3);
      expect(await look()).toEqual(before);
      expect(sb.read(hooks)).toContain(sb.bin);
      expect(existsSync(recordPath(sb.ctx("cursor"), file))).toBe(false);
      expect(leftovers(sb)).toEqual([]);
      // Nothing of LEMON is in it, so Disconnect has nothing to say of it.
      expect((await sb.disconnect("cursor")).failed).toEqual([]);
      expect(sb.read(hooks)).toBe('{ "version": 1 }');
      expect(await look()).toEqual(before);
    }),
  );

  it.each(about)("Disconnect says $why of a file with a record, and does the others", (one) =>
    sandbox(async (sb) => {
      const { why, make } = one;
      await sb.connect("cursor");
      const file = sb.file("cursor", "mcp.json");
      const record = recordPath(sb.ctx("cursor"), file);
      rmSync(file);
      make(sb, file);
      const out = await sb.disconnect("cursor");
      expect(existsSync(sb.file("cursor", "hooks.json"))).toBe(false);
      // A file without an entry of LEMON needs no change, so it may be read-only. Behind a link to
      // nowhere nothing of LEMON is left either.
      const done = ["readOnly", "folder", "nowhere"].includes(why);
      expect(out.failed).toEqual(done ? [] : [{ path: file, why }]);
      // The record stays for the next try.
      expect(existsSync(record)).toBe(!done);
    }),
  );

  it("Disconnect says that a connected file is read-only, and can be tried again", () =>
    sandbox(async (sb) => {
      await sb.connect("cursor");
      const file = sb.file("cursor", "mcp.json");
      chmodSync(file, 0o444);
      const bytes = sb.read(file);
      const out = await sb.disconnect("cursor");
      expect(out.failed).toEqual([{ path: file, why: "readOnly" }]);
      expect(sb.read(file)).toBe(bytes);
      expect(readdirSync(join(sb.home, ".cursor"))).toEqual(["mcp.json"]);
      chmodSync(file, 0o644);
      expect((await sb.disconnect("cursor")).failed).toEqual([]);
      expect(readdirSync(sb.home)).toEqual([]);
    }));

  it("a write that fails half way leaves the file and no record of it", () =>
    sandbox(async (sb) => {
      sb.write(sb.file("cursor", "hooks.json"), '{ "version": 1 }');
      const file = sb.write(sb.file("cursor", "mcp.json"), "{}");
      const before = sb.snapshot();
      // Something is where the new file is written first, and it is no file.
      const block = `${file}.${process.pid}.tmp`;
      mkdirSync(block);
      const out = await sb.connect("cursor");
      expect(out.failed).toMatchObject([{ path: file, why: "notWritten" }]);
      expect(out.failed[0]?.code).toMatch(/^E[A-Z_]+$/);
      expect(sb.read(file)).toBe("{}");
      expect(existsSync(recordPath(sb.ctx("cursor"), file))).toBe(false);
      rmdirSync(block);
      // It can be connected once the obstacle is gone, and everything comes back.
      expect(await sb.connect("cursor")).toEqual({ changed: [file], failed: [] });
      expect((await sb.disconnect("cursor")).failed).toEqual([]);
      expect(sb.snapshot()).toEqual(before);
    }));

  it("a write that fails in a folder Connect made takes the folder away again", () =>
    sandbox(async (sb) => {
      const spec = sb.files("cursor").find(({ whole }) => whole);
      if (!spec) throw new Error("no skill");
      const block = `${spec.path}.${process.pid}.tmp`;
      const { connectFiles } = await import("./restore.ts");
      // The folder is there only once the write has begun.
      const odd = {
        ...spec,
        connect: (text: string | null, record: null) => {
          mkdirSync(block, { recursive: true });
          return spec.connect(text, record);
        },
      };
      const out = await connectFiles(sb.ctx("cursor"), [odd]);
      expect(out.failed).toMatchObject([{ path: spec.path, why: "notWritten" }]);
      expect(existsSync(spec.path)).toBe(false);
      expect(existsSync(recordPath(sb.ctx("cursor"), spec.path))).toBe(false);
    }));
});

describe("a file that changes while it is written (section 4.3)", () => {
  /** Runs `between` after the plan for `path` was made and before it is written. */
  const meanwhile = (sb: Sandbox, path: string, between: () => void) =>
    sb.files("claude-code").map((spec) =>
      spec.path === path
        ? {
            ...spec,
            connect: (text: string | null, record: Parameters<typeof spec.connect>[1]) => {
              const planned = spec.connect(text, record);
              between();
              return planned;
            },
          }
        : spec,
    );

  it("is read again, so that nothing another program wrote is lost", () =>
    sandbox(async (sb) => {
      const { connectFiles } = await import("./restore.ts");
      const file = sb.write(sb.file("claude-code", ".claude.json"), '{ "n": 0 }');
      let n = 0;
      const specs = meanwhile(sb, file, () => {
        if (++n <= 2) sb.write(file, `{ "n": ${n} }`);
      });
      const out = await connectFiles(sb.ctx("claude-code"), specs);
      expect(out.failed).toEqual([]);
      expect(n).toBe(3);
      expect(JSON.parse(sb.read(file))).toMatchObject({ n: 2, mcpServers: { lemonade: {} } });
      expect(leftovers(sb)).toEqual([]);
      await sb.disconnect("claude-code");
      expect(sb.read(file)).toBe('{ "n": 2 }');
    }));

  it("is left alone when it does not hold still, and has no record", () =>
    sandbox(async (sb) => {
      const { connectFiles } = await import("./restore.ts");
      const file = sb.write(sb.file("claude-code", ".claude.json"), '{ "n": 0 }');
      let n = 0;
      const specs = meanwhile(sb, file, () => sb.write(file, `{ "n": ${++n} }`));
      const out = await connectFiles(sb.ctx("claude-code"), specs);
      expect(out.failed).toEqual([{ path: file, why: "busy" }]);
      expect(out.changed).toHaveLength(2);
      expect(sb.read(file)).toBe(`{ "n": ${n} }`);
      expect(existsSync(recordPath(sb.ctx("claude-code"), file))).toBe(false);
      expect(leftovers(sb)).toEqual([]);
    }));
});
