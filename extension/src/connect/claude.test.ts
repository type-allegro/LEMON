// Connect for Claude Code (docs/extension.md section 4.14, CN6 and CN7).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test";
import { connectFiles, type Context } from "./restore";
import { claudeFiles, projectKey } from "./tools";
import { connectTool, disconnectTool } from "./run";
import { SKILL_TEXT } from "./skills";

const manifest = JSON.parse(
  readFileSync(join(process.cwd(), "extension", "package.json"), "utf8"),
) as {
  contributes: { commands: { command: string; title: string }[] };
};
const en = JSON.parse(
  readFileSync(join(process.cwd(), "extension", "package.nls.json"), "utf8"),
) as Record<string, string>;
const ko = JSON.parse(
  readFileSync(join(process.cwd(), "extension", "package.nls.ko.json"), "utf8"),
) as Record<string, string>;

describe("connect claude", () => {
  it("contributes the Connect commands with an English and a Korean title", () => {
    for (const id of ["lemon.connectClaudeCode", "lemon.disconnectClaudeCode"]) {
      const key = String(
        manifest.contributes.commands.find((c) => c.command === id)?.title,
      ).replace(/^%|%$/g, "");
      expect(en[key], id).toMatch(/onnect/);
      expect(ko[key], id).toContain("연결");
    }
  });

  it("writes the hooks, the registration and the skill, and Disconnect takes them away", async () => {
    const sb = new Sandbox();
    try {
      expect(await connectTool("claude-code", sb.plan())).toEqual({
        ok: true,
        changed: ["settings.local.json", ".claude.json", "SKILL.md"],
      });
      const bin = `${sb.root.replace(/\\/g, "/")}/bin/lemon-host${process.platform === "win32" ? ".exe" : ""}`;
      const settings = JSON.parse(sb.read(join(sb.ws, ".claude", "settings.local.json")));
      expect(Object.keys(settings.hooks)).toEqual([
        "SessionStart",
        "UserPromptSubmit",
        "PreToolUse",
        "PostToolUse",
        "PostToolUseFailure",
        "Stop",
        "SessionEnd",
      ]);
      expect(settings.hooks.PreToolUse[0].matcher).toBe("*");
      expect(settings.hooks.PreToolUse[0].hooks[0]).toEqual({
        type: "command",
        command: bin,
        args: [
          "record",
          "--root",
          sb.root.replace(/\\/g, "/"),
          "--source",
          "claude-code",
          "--phase",
          "pre",
        ],
        timeout: 10,
      });
      const json = JSON.parse(sb.read(join(sb.home, ".claude.json")));
      expect(json.projects[sb.ws].mcpServers.lemon).toEqual({
        type: "stdio",
        command: bin,
        args: ["mcp", "--root", sb.root.replace(/\\/g, "/")],
        env: {},
      });
      expect(sb.read(join(sb.home, ".claude", "skills", "lemon", "SKILL.md"))).toBe(SKILL_TEXT);
      await disconnectTool("claude-code", sb.plan());
      expect(readdirSync(sb.ws)).toEqual([]);
      expect(readdirSync(sb.home)).toEqual([]);
    } finally {
      sb.dispose();
    }
  });

  it("uses $CLAUDE_CONFIG_DIR for the registration and the skill", async () => {
    const sb = new Sandbox();
    try {
      const dir = join(sb.base, "claude config");
      sb.env = { ...sb.env, CLAUDE_CONFIG_DIR: dir };
      await connectTool("claude-code", sb.plan());
      expect(Object.keys(JSON.parse(sb.read(join(dir, ".claude.json"))).projects)).toEqual([sb.ws]);
      expect(sb.read(join(dir, "skills", "lemon", "SKILL.md"))).toBe(SKILL_TEXT);
      expect(readdirSync(sb.home)).toEqual([]);
    } finally {
      sb.dispose();
    }
  });
});

describe("CN6: the project key of .claude.json", () => {
  it("uses an existing key that differs in case and separators on Windows", async () => {
    {
      const platform = "win32" as const;
      const variants = [
        "C:\\Users\\Me\\Work Space",
        "c:/users/me/work space",
        "C:/Users/Me/Work Space/",
        "C:\\USERS\\ME\\WORK SPACE\\",
      ];
      for (const existing of variants) {
        const sb = new Sandbox();
        try {
          const ctx: Context = { root: sb.root, tool: "claude-code" };
          sb.write(
            join(sb.home, ".claude.json"),
            JSON.stringify({ projects: { [existing]: { allowedTools: [] } } }, null, 2) + "\n",
          );
          const spec = claudeFiles(
            sb.plan({ platform, workspace: "C:\\Users\\Me\\Work Space" }),
          ).filter((s) => s.name === ".claude.json");
          expect((await connectFiles(ctx, spec)).ok).toBe(true);
          const projects = JSON.parse(sb.read(join(sb.home, ".claude.json"))).projects;
          expect(Object.keys(projects), existing).toEqual([existing]);
          expect(projects[existing].mcpServers.lemon.type).toBe("stdio");
          expect(projects[existing].allowedTools).toEqual([]);
        } finally {
          sb.dispose();
        }
      }
    }
  });

  it("adds a key in the OS's own form when none is equal, and compares exactly elsewhere", () => {
    expect(projectKey({ "/Home/U/App": {} }, "/home/u/app", "linux")).toBe("/home/u/app");
    expect(projectKey({ "/home/u/app/": {} }, "/home/u/app", "linux")).toBe("/home/u/app/");
    expect(projectKey({ "C:/x/App": {} }, "C:\\x\\app", "win32")).toBe("C:/x/App");
    expect(projectKey({}, "C:\\x\\app", "win32")).toBe("C:\\x\\app");
    expect(projectKey(undefined, "/a", "darwin")).toBe("/a");
    expect(projectKey("oops", "/a", "darwin")).toBe("/a");
  });
});

describe("CN7: Claude Code rewrites .claude.json while LEMON is connected", () => {
  it("removes the member by splice with no claude on PATH and no process started", async () => {
    const sb = new Sandbox();
    const path = process.env.PATH;
    try {
      const file = sb.write(
        join(sb.home, ".claude.json"),
        `{"numStartups":3,"projects":{${JSON.stringify(sb.ws)}:{"allowedTools":[],"history":[1,2]}}}`,
      );
      await connectTool("claude-code", sb.plan());
      // Claude Code rewrites the whole file: the member stays, other keys change, the layout differs.
      const parsed = JSON.parse(sb.read(file));
      parsed.numStartups = 4;
      parsed.tipsHistory = { a: 1 };
      parsed.projects[sb.ws].history.push(3);
      parsed.projects["/another/project"] = { allowedTools: ["Bash"] };
      sb.write(file, JSON.stringify(parsed, null, 2));
      process.env.PATH = "";
      const out = await disconnectTool("claude-code", sb.plan());
      expect(out.notes).toContainEqual({ file: ".claude.json", kind: "removed" });
      const left = JSON.parse(sb.read(file));
      expect(left).toEqual({
        numStartups: 4,
        tipsHistory: { a: 1 },
        projects: {
          [sb.ws]: { allowedTools: [], history: [1, 2, 3] },
          "/another/project": { allowedTools: ["Bash"] },
        },
      });
      // Nothing in Connect starts a process: it splices the file itself (EX1).
      for (const name of readdirSync(__dirname).filter(
        (f) => f.endsWith(".ts") && !f.endsWith(".test.ts"),
      )) {
        expect(readFileSync(join(__dirname, name), "utf8"), name).not.toMatch(
          /child_process|execFile|spawn\(/,
        );
      }
    } finally {
      process.env.PATH = path;
      sb.dispose();
    }
  });
});
