// How the files of an agent stand: absent, connected, older, kept, and what is wrong
// (docs/desktop.md sections 4.1 to 4.5; CN8 of docs/extension.md).
import { mkdirSync, rmSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Tool } from "../../shared/journal.ts";
import { setLanguage } from "../../ui/l10n/index.ts";
import { disk } from "../testing/memoryDisk.ts";
import { OLD_HOST, Sandbox, TOOLS } from "./sandbox.test.ts";
import { connectedBy, fileState, itemsOf, ruleFolders, shown, worstTrust } from "./state.ts";
import { connectFiles, readBytes } from "./restore.ts";
import { sha256 } from "./text.ts";
import { problemWords } from "./words.ts";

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

afterEach(() => setLanguage("en"));

const statesOf = (sb: Sandbox, tool: Tool, root?: string) =>
  Promise.all(sb.files(tool, root).map((spec) => fileState(sb.ctx(tool), spec, sb.home)));

/** `connected`, or the names of the files that are not, with their state and problem. */
async function look(sb: Sandbox, tool: Tool, root?: string) {
  const files = await statesOf(sb, tool, root);
  const odd = files
    .filter(({ state }) => state !== "connected")
    .map(({ path, state, problem }) => [path.split(/[\\/]/).at(-1), state, problem]);
  return odd.length === 0 ? "connected" : odd;
}

async function withSandbox(check: (sb: Sandbox) => Promise<void>): Promise<void> {
  const sb = new Sandbox(disk.root);
  try {
    await check(sb);
  } finally {
    sb.dispose();
  }
}

const CHANGED =
  "LEMON’s entries in this file were changed or removed. Connect again to restore them.";

describe("CN8: each partial state", () => {
  it.each(TOOLS)("%s: not connected, then connected, then not", (tool) =>
    withSandbox(async (sb) => {
      const none = await statesOf(sb, tool);
      expect(connectedBy(none)).toBe("no");
      expect(none.every(({ state, problem }) => state === "absent" && problem === null)).toBe(true);
      await sb.connect(tool);
      expect(await look(sb, tool)).toBe("connected");
      expect(connectedBy(await statesOf(sb, tool))).toBe("yes");
      await sb.disconnect(tool);
      expect(await statesOf(sb, tool)).toEqual(none);
    }),
  );

  it("lists every file with what it gains, with ~ for the home folder", () =>
    withSandbox(async (sb) => {
      const at = (...parts: string[]) => join("~", ...parts);
      const list = async (tool: Tool) =>
        (await statesOf(sb, tool)).map(({ path, adds }) => [path, adds]);
      expect(await list("claude-code")).toEqual([
        [at(".claude", "settings.json"), ["hooks", "permission"]],
        [at(".claude.json"), ["server"]],
        [at(".claude", "skills", "lemon", "SKILL.md"), ["skill"]],
      ]);
      expect(await list("codex")).toEqual([
        [join(sb.codexHome, "hooks.json"), ["hooks"]],
        [join(sb.codexHome, "config.toml"), ["server"]],
        [join(sb.codexHome, "skills", "lemon", "SKILL.md"), ["skill"]],
      ]);
      expect(await list("cursor")).toEqual([
        [at(".cursor", "hooks.json"), ["hooks"]],
        [at(".cursor", "mcp.json"), ["server"]],
        [at(".cursor", "cli-config.json"), ["permission"]],
        [at(".cursor", "skills", "lemon", "SKILL.md"), ["skill"]],
      ]);
    }));

  it("Claude Code: a missing skill, a changed registration, changed hooks and a new root", () =>
    withSandbox(async (sb) => {
      await sb.connect("claude-code");
      rmSync(sb.file("claude-code", "SKILL.md"));
      expect(await look(sb, "claude-code")).toEqual([["SKILL.md", "absent", null]]);
      expect(connectedBy(await statesOf(sb, "claude-code"))).toBe("part");
      await sb.connect("claude-code");
      expect(await look(sb, "claude-code")).toBe("connected");

      const json = sb.file("claude-code", ".claude.json");
      sb.write(json, sb.read(json).replace("lemonade-host", "other-host"));
      expect(await look(sb, "claude-code")).toEqual([[".claude.json", "absent", null]]);
      await sb.connect("claude-code");
      expect(await look(sb, "claude-code")).toBe("connected");

      const settings = sb.file("claude-code", "settings.json");
      sb.write(settings, sb.read(settings).replace('"timeout": 10', '"timeout": 99'));
      expect(await look(sb, "claude-code")).toEqual([["settings.json", "older", CHANGED]]);
      await sb.connect("claude-code");

      // The data folder is another one: an older path in every registration.
      const moved = join(sb.base, "moved root");
      expect(await look(sb, "claude-code", moved)).toEqual([
        ["settings.json", "older", null],
        [".claude.json", "older", null],
      ]);
      await connectFiles(sb.ctx("claude-code"), sb.files("claude-code", moved));
      expect(await look(sb, "claude-code", moved)).toBe("connected");
    }));

  it("Codex: only a foreign table, a table without the long timeout, a missing skill", () =>
    withSandbox(async (sb) => {
      const config = sb.write(
        sb.file("codex", "config.toml"),
        '[mcp_servers.lemonade]\ncommand = "x"\nargs = []\n',
      );
      expect(connectedBy(await statesOf(sb, "codex"))).toBe("no");
      await sb.connect("codex");
      expect(await look(sb, "codex")).toBe("connected");
      sb.write(
        config,
        sb.read(config).replace("tool_timeout_sec = 86400\n", "tool_timeout_sec = 300\n"),
      );
      expect(await look(sb, "codex")).toEqual([["config.toml", "older", CHANGED]]);
      await sb.connect("codex");
      rmSync(join(sb.codexHome, "skills"), { recursive: true });
      expect(await look(sb, "codex")).toEqual([["SKILL.md", "absent", null]]);
    }));

  it("Cursor: a permission and a hook the person removed", () =>
    withSandbox(async (sb) => {
      await sb.connect("cursor");
      const allow = sb.file("cursor", "cli-config.json");
      sb.write(allow, sb.read(allow).replace("Mcp(lemonade:*)", "Mcp(other:*)"));
      expect(await look(sb, "cursor")).toEqual([["cli-config.json", "absent", null]]);
      await sb.connect("cursor");
      const hooks = sb.file("cursor", "hooks.json");
      const doc = JSON.parse(sb.read(hooks));
      delete doc.hooks.stop;
      sb.write(hooks, JSON.stringify(doc));
      expect(await look(sb, "cursor")).toEqual([["hooks.json", "older", CHANGED]]);
    }));

  it("keeps apart what an older version wrote, what it lacked and what the person changed", () =>
    withSandbox(async (sb) => {
      const [spec] = sb.files("cursor");
      if (!spec) throw new Error("no hooks");
      const states = async (root?: string) => {
        const [one] = sb.files("cursor", root);
        const bytes = await readBytes(spec.path);
        const items = await itemsOf(sb.ctx("cursor"), one ?? spec, bytes?.toString() ?? null);
        return new Set(items.map(({ state }) => state));
      };
      await sb.connect("cursor");
      expect(await states()).toEqual(new Set(["ok"]));
      expect(await states(join(sb.base, "new root"))).toEqual(new Set(["ok", "older"]));
      sb.write(spec.path, sb.read(spec.path).replace('"timeout": 10', '"timeout": 1'));
      expect(await states()).toEqual(new Set(["ok", "changed"]));
    }));

  it("the skill of somebody else is kept, and does not make an agent connected", () =>
    withSandbox(async (sb) => {
      sb.write(sb.file("codex", "SKILL.md"), "# mine\n");
      expect(await look(sb, "codex")).toEqual([
        ["hooks.json", "absent", null],
        ["config.toml", "absent", null],
        ["SKILL.md", "kept", null],
      ]);
      expect(connectedBy(await statesOf(sb, "codex"))).toBe("no");
      await sb.connect("codex");
      expect(await look(sb, "codex")).toEqual([["SKILL.md", "kept", null]]);
      expect(connectedBy(await statesOf(sb, "codex"))).toBe("yes");
    }));

  it("the app's own skill alone does not make an agent connected either", () =>
    withSandbox(async (sb) => {
      await sb.connect("codex");
      rmSync(sb.file("codex", "hooks.json"));
      expect(connectedBy(await statesOf(sb, "codex"))).toBe("part");
      rmSync(sb.file("codex", "config.toml"));
      expect(connectedBy(await statesOf(sb, "codex"))).toBe("no");
    }));

  it("says before Connect what will stop it", () =>
    withSandbox(async (sb) => {
      const unreadable = "LEMON cannot read this file. Fix it, then try again.";
      const hooks = sb.write(sb.file("codex", "hooks.json"), "{ nope");
      const config = sb.write(sb.file("codex", "config.toml"), "a = 1\n");
      await chmod(config, 0o444);
      mkdirSync(sb.file("codex", "SKILL.md"), { recursive: true });
      expect(await look(sb, "codex")).toEqual([
        ["hooks.json", "absent", unreadable],
        ["config.toml", "absent", "This file is read-only. Make it writable, then try again."],
        ["SKILL.md", "absent", unreadable],
      ]);
      // LEMON is in a broken file, so it is not simply absent.
      sb.write(hooks, `{ "hooks": "${OLD_HOST}`);
      expect((await statesOf(sb, "codex"))[0]).toMatchObject({
        state: "older",
        problem: unreadable,
      });
    }));
});

describe("the rules of Cursor in the settings", () => {
  it("are listed by project with the rule and the exclude file", () =>
    withSandbox(async (sb) => {
      const project = join(sb.home, "code", "app");
      const path = join(project, ".cursor", "rules", "lemonade.mdc");
      const exclude = sb.write(join(project, ".git", "info", "exclude"), "/r\n");
      const note = { file: "n", path, sha256: sha256("rule"), exclude, line: "/r", was: null };
      const states = async () =>
        (await ruleFolders([note], sb.home)).map((folder) => [
          folder.path,
          folder.files.map(({ state }) => state),
        ]);
      const shownAt = join("~", "code", "app");
      expect(await states()).toEqual([[shownAt, ["absent", "connected"]]]);
      sb.write(path, "rule");
      expect(await states()).toEqual([[shownAt, ["connected", "connected"]]]);
      sb.write(path, "mine");
      sb.write(exclude, "");
      expect(await states()).toEqual([[shownAt, ["kept", "absent"]]]);
      const [folder] = await ruleFolders([{ ...note, exclude: null }], sb.home);
      expect(folder?.files).toHaveLength(1);
      expect(dirname(folder?.files[0]?.path ?? "")).toBe(join(shownAt, ".cursor", "rules"));
    }));
});

describe("what is shown", () => {
  it("a path of the home folder begins with ~, and one like it does not", () => {
    const home = join("/home", "u");
    expect(shown(home, home)).toBe("~");
    expect(shown(join(home, ".claude.json"), home)).toBe(join("~", ".claude.json"));
    expect(shown(home + "2", home)).toBe(home + "2");
    expect(shown(join("/etc", "x"), home)).toBe(join("/etc", "x"));
  });

  it("the trust is the worst of all folders", () => {
    expect(worstTrust([])).toBe("ok");
    expect(worstTrust(["ok", null])).toBe("ok");
    expect(worstTrust(["ok", "unknown"])).toBe("unknown");
    expect(worstTrust(["unknown", "needed", "ok"])).toBe("needed");
  });

  it("every problem has a sentence in both languages that says what to do", () => {
    const whys = [
      "unreadable",
      "nowhere",
      "chain",
      "readOnly",
      "folder",
      "busy",
      "notWritten",
      "changed",
    ] as const;
    const say = () =>
      whys.map((why) =>
        problemWords({ path: "/a", why, ...(why === "notWritten" && { code: "EIO" }) }),
      );
    const english = say();
    setLanguage("ko");
    const korean = say();
    expect(new Set([...english, ...korean]).size).toBe(whys.length * 2);
    for (const text of english) expect(text).toMatch(/^[^가-힣{}]+\. [A-Z][^가-힣{}]+\.$/);
    for (const text of korean)
      expect(text).toMatch(/^[^{}]*[가-힣][^{}]*\. [^{}]*[가-힣][^{}]*\.$/);
    expect(english[whys.indexOf("notWritten")]).toContain("(EIO)");
  });
});
