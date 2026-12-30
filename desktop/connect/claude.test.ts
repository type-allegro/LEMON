// Connect for Claude Code (docs/desktop.md sections 4.1 and 4.3, and CN7 of docs/extension.md).
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostOf } from "./command.ts";
import { claudeServerSpec } from "./hooks.ts";
import { connectFiles, disconnectFiles } from "./restore.ts";
import { Sandbox, TEXTS } from "./sandbox.test.ts";
import { specsOf } from "./tools.ts";

async function withSandbox(check: (sb: Sandbox) => Promise<void>): Promise<void> {
  const sb = new Sandbox();
  try {
    await check(sb);
  } finally {
    sb.dispose();
  }
}

const server = (sb: Sandbox) => ({ type: "stdio", command: sb.bin, args: ["mcp"] });

describe("connect claude", () => {
  it("writes the hooks, the registration and the skill, and Disconnect takes them away", () =>
    withSandbox(async (sb) => {
      const settings = join(sb.home, ".claude", "settings.json");
      const json = join(sb.home, ".claude.json");
      const skill = join(sb.home, ".claude", "skills", "lemon", "SKILL.md");
      expect(await sb.connect("claude-code")).toEqual({
        changed: [settings, json, skill],
        failed: [],
      });
      expect(Object.keys(JSON.parse(sb.read(settings)).hooks)).toEqual([
        "UserPromptExpansion",
        "PermissionRequest",
        "PreToolUse",
        "SessionStart",
        "SessionEnd",
      ]);
      expect(JSON.parse(sb.read(json))).toEqual({ mcpServers: { lemonade: server(sb) } });
      expect(sb.read(skill)).toBe(TEXTS.skill);
      expect(await sb.disconnect("claude-code")).toEqual({
        changed: [settings, json, skill],
        failed: [],
      });
      expect(readdirSync(sb.home)).toEqual([]);
    }));

  it("keeps .claude.json in a folder that $CLAUDE_CONFIG_DIR names", () =>
    withSandbox(async (sb) => {
      const path = join(sb.base, "claude config");
      const host = hostOf(sb.root, sb.platform);
      const folder = { path, standard: false, named: true };
      const specs = specsOf("claude-code", folder, { host, texts: TEXTS, home: sb.home });
      await connectFiles(sb.ctx("claude-code"), specs);
      expect(JSON.parse(sb.read(join(path, ".claude.json"))).mcpServers.lemonade).toEqual(
        server(sb),
      );
      expect(sb.read(join(path, "skills", "lemon", "SKILL.md"))).toBe(TEXTS.skill);
      expect(readdirSync(sb.home)).toEqual([]);
      await disconnectFiles(sb.ctx("claude-code"), specs);
      expect(existsSync(path)).toBe(false);
    }));

  it("keeps both when the variable names the default folder", () => {
    const host = hostOf("/r", "linux");
    const folder = { path: join("/h", ".claude"), standard: true, named: true };
    const paths = specsOf("claude-code", folder, { host, texts: TEXTS, home: "/h" }).map(
      ({ path }) => path,
    );
    expect(paths).toContain(join("/h", ".claude.json"));
    expect(paths).toContain(join("/h", ".claude", ".claude.json"));
  });
});

describe("the entry of .claude.json", () => {
  it("is the top-level server, and the projects are not touched", () =>
    withSandbox(async (sb) => {
      const projects = {
        "/a": { mcpServers: { lemonade: { command: "/x/lemonade-host", args: ["mcp"] } } },
      };
      const file = sb.write(join(sb.home, ".claude.json"), JSON.stringify({ projects }));
      await sb.connect("claude-code");
      const now = JSON.parse(sb.read(file));
      expect(now.projects).toEqual(projects);
      expect(now.mcpServers.lemonade).toEqual(server(sb));
      await sb.disconnect("claude-code");
      expect(JSON.parse(sb.read(file))).toEqual({ projects });
    }));

  it("leaves a server of the person with this name in the record and gives it back", () =>
    withSandbox(async (sb) => {
      const theirs = { command: "npx", args: ["lemonade"] };
      const file = sb.write(
        join(sb.home, ".claude.json"),
        JSON.stringify({ mcpServers: { lemonade: theirs } }, null, 2),
      );
      await sb.connect("claude-code");
      expect(JSON.parse(sb.read(file)).mcpServers.lemonade).toEqual(server(sb));
      sb.write(file, sb.read(file) + "\n");
      await sb.disconnect("claude-code");
      expect(JSON.parse(sb.read(file))).toEqual({ mcpServers: { lemonade: theirs } });
    }));

  it("is spliced out while a Claude Code runs, and is never the whole file of before", () =>
    withSandbox(async (sb) => {
      // The bytes are as Connect left them, but Claude Code can have read them and write soon.
      const file = sb.write(join(sb.home, ".claude.json"), '{"mcpServers": {"other": {}} }');
      const spec = claudeServerSpec(file, hostOf(sb.root, sb.platform));
      for (const runs of [true, false]) {
        let asked = 0;
        const running = async () => (asked++, runs);
        const ctx = { ...sb.ctx("claude-code"), running };
        await connectFiles(ctx, [spec]);
        expect(asked).toBe(0);
        await disconnectFiles(ctx, [spec]);
        expect(asked).toBe(1);
        expect(JSON.parse(sb.read(file))).toEqual({ mcpServers: { other: {} } });
      }
      expect(sb.read(file)).toBe('{"mcpServers": {"other": {}} }');
    }));
});

describe("CN7: Claude Code rewrites .claude.json while LEMON is connected", () => {
  it("removes the member and keeps everything Claude Code wrote", () =>
    withSandbox(async (sb) => {
      const file = sb.write(
        join(sb.home, ".claude.json"),
        '{"numStartups":3,"projects":{"/a":{"allowedTools":[],"history":[1,2]}}}',
      );
      await sb.connect("claude-code");
      // Claude Code rewrites the whole file: the member stays, other keys change, the layout differs.
      const parsed = JSON.parse(sb.read(file));
      parsed.numStartups = 4;
      parsed.tipsHistory = { a: 1 };
      parsed.projects["/a"].history.push(3);
      parsed.projects["/another/project"] = { allowedTools: ["Bash"] };
      sb.write(file, JSON.stringify(parsed, null, 2));
      expect((await sb.disconnect("claude-code")).failed).toEqual([]);
      expect(JSON.parse(sb.read(file))).toEqual({
        numStartups: 4,
        tipsHistory: { a: 1 },
        projects: {
          "/a": { allowedTools: [], history: [1, 2, 3] },
          "/another/project": { allowedTools: ["Bash"] },
        },
      });
    }));
});
