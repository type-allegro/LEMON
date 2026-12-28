// Which settings folders are found (docs/desktop.md section 4.2).
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readCalls } from "./calls.ts";
import { candidates, existing, folderOfFile } from "./folders.ts";
import { Sandbox } from "./sandbox.test.ts";

async function withSandbox(check: (sb: Sandbox) => Promise<void>): Promise<void> {
  const sb = new Sandbox();
  try {
    await check(sb);
  } finally {
    sb.dispose();
  }
}

describe("the settings folders", () => {
  it("are the default one and the named ones that exist, in this order", () =>
    withSandbox(async (sb) => {
      const make = (name: string) => {
        mkdirSync(join(sb.base, name), { recursive: true });
        return join(sb.base, name);
      };
      const one = make("설정 하나");
      const two = make("two");
      const standard = join(sb.home, ".claude");
      const find = (...values: (string | undefined)[]) =>
        existing(candidates("claude-code", sb.home, values));
      expect(await find(two, undefined, join(sb.base, "gone"), one)).toEqual([
        { path: two, standard: false, named: true },
        { path: one, standard: false, named: true },
      ]);
      mkdirSync(standard);
      expect((await find(one, two, one + "/", ` ${two} `)).map(({ path }) => path)).toEqual([
        standard,
        one,
        two,
      ]);
      // A file, an empty value and a path that depends on a project name no folder.
      const file = sb.write(join(sb.base, "file"), "");
      expect(await find(file, "", "  ", "two", "./two", "~/x")).toHaveLength(1);
    }));

  it("count once when two of them are the same by a link", () =>
    withSandbox(async (sb) => {
      const real = join(sb.base, "dotfiles", "codex");
      mkdirSync(real, { recursive: true });
      const link = join(sb.home, ".codex");
      symlinkSync(real, link, "junction");
      const found = await existing(candidates("codex", sb.home, [real, link]));
      expect(found).toEqual([{ path: link, standard: true, named: true }]);
    }));

  it("are known from a file of a record", () => {
    const home = join("/home", "u");
    const standard = { path: join(home, ".claude"), standard: true, named: false };
    const named = { path: join("/x", "c"), standard: false, named: true };
    const of = (...parts: string[]) => folderOfFile("claude-code", join(...parts), home);
    expect(of(home, ".claude.json")).toEqual(standard);
    expect(of(home, ".claude", "settings.json")).toEqual(standard);
    expect(of(home, ".claude", "skills", "lemon", "SKILL.md")).toEqual(standard);
    expect(of("/x", "c", ".claude.json")).toEqual(named);
    expect(of("/x", "c", "settings.json")).toEqual(named);
    expect(of("/x", "c", "skills", "lemon", "SKILL.md")).toEqual(named);
  });
});

describe("the called conversations", () => {
  it("name a folder and say whether a hook ran", () =>
    withSandbox(async (sb) => {
      const calls = join(sb.root, "calls", "codex");
      const base = { v: 1, agent: "codex", called: 5, times: 1 };
      sb.write(join(calls, "a.json"), JSON.stringify({ ...base, config: "/c", by: "hook" }));
      sb.write(join(calls, "b.json"), JSON.stringify({ ...base, by: "command" }));
      sb.write(join(calls, "c.json"), JSON.stringify(base));
      sb.write(join(calls, "half.json"), '{ "v": 1');
      sb.write(join(calls, "d.json.1.tmp"), "{}");
      sb.write(join(sb.root, "calls", "live", "1-1.json"), "{}");
      expect(await readCalls(sb.root, "codex")).toEqual([
        { config: "/c", called: 5, byHook: true },
        { config: null, called: 5, byHook: false },
        { config: null, called: 5, byHook: false },
      ]);
      expect(await readCalls(sb.root, "claude-code")).toEqual([]);
      expect(existsSync(join(sb.root, "calls", "claude-code"))).toBe(false);
    }));
});
