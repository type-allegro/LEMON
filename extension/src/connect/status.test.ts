// How a tool stands: Connected, Needs attention with the reason, Not connected
// (docs/extension.md section 4.14, CN8).
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Sandbox } from "./sandbox.test";
import { connectTool } from "./run";
import { statusLabel, statusOf, toolStatus } from "./status";
import { filesOf, type ToolId } from "./tools";
import { disk } from "../../test/memoryDisk";

// Every sandbox of this file is on the memory disk (extension/test/memoryDisk.ts): Connect writes a record and a
// file by temporary file and rename for each of its files, and on the real disk of a loaded Windows
// machine those writes took longer than a test's 5 s. Other paths stay on the real disk.
vi.mock("node:fs", async (actual) => {
  const memory = await import("../../test/memoryDisk.js");
  return memory.memoryFs(memory.disk, await actual<typeof import("node:fs")>());
});
vi.mock("node:fs/promises", async (actual) => {
  const memory = await import("../../test/memoryDisk.js");
  return memory.memoryPromises(memory.disk, await actual<typeof import("node:fs/promises")>());
});

const manifest = JSON.parse(
  readFileSync(join(process.cwd(), "extension", "package.json"), "utf8"),
) as {
  contributes: { commands: { command: string; title: string }[] };
};
const nls = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<
    string,
    string
  >;

const label = async (tool: ToolId, sb: Sandbox, other = {}) =>
  statusLabel(await toolStatus(filesOf(tool, sb.plan(other))));

describe("connect status", () => {
  it("contributes the Connect an Agent command with an English and a Korean title", () => {
    const key = String(
      manifest.contributes.commands.find((c) => c.command === "lemon.connectAgent")?.title,
    ).replace(/^%|%$/g, "");
    expect(nls("package.nls.json")[key]).toMatch(/onnect/);
    expect(nls("package.nls.ko.json")[key]).toContain("연결");
  });
});

describe("CN8: each partial state", () => {
  it.each(["claude-code", "codex", "cursor"] as ToolId[])(
    "%s: Not connected, then Connected",
    async (tool) => {
      const sb = new Sandbox(disk.root);
      try {
        expect(await label(tool, sb)).toBe("Not connected");
        await connectTool(tool, sb.plan());
        expect(await label(tool, sb)).toBe("Connected");
      } finally {
        sb.dispose();
      }
    },
  );

  it("Claude Code: a missing skill, a changed registration, old hooks and a new root", async () => {
    const sb = new Sandbox(disk.root);
    try {
      await connectTool("claude-code", sb.plan());
      const skill = join(sb.home, ".claude", "skills", "lemon", "SKILL.md");
      rmSync(skill);
      expect(await label("claude-code", sb)).toBe(
        "Needs attention: the instructions in SKILL.md are missing or changed",
      );
      await connectTool("claude-code", sb.plan());
      expect(await label("claude-code", sb)).toBe("Connected");

      const json = join(sb.home, ".claude.json");
      sb.write(json, sb.read(json).replace("lemon-host", "other-host"));
      expect(await label("claude-code", sb)).toBe(
        "Needs attention: the MCP registration in .claude.json is missing or out of date",
      );
      await connectTool("claude-code", sb.plan());
      expect(await label("claude-code", sb)).toBe("Connected");

      const settings = join(sb.ws, ".claude", "settings.local.json");
      sb.write(settings, sb.read(settings).replace('"timeout": 10', '"timeout": 99'));
      expect(await label("claude-code", sb)).toBe(
        "Needs attention: the hooks in settings.local.json are missing or out of date",
      );
      await connectTool("claude-code", sb.plan());

      // The root changed (an old binary path in every registration).
      const moved = { root: join(sb.base, "moved root") };
      const status = await toolStatus(filesOf("claude-code", sb.plan(moved)));
      expect(status.state).toBe("needs-attention");
      expect(statusLabel(status)).toMatch(/^Needs attention: the hooks in settings.local.json/);
      await connectTool("claude-code", sb.plan(moved));
      expect(await label("claude-code", sb, moved)).toBe("Connected");
    } finally {
      sb.dispose();
    }
  });

  it("Codex: only the registration, a table without the long timeout, a missing skill", async () => {
    const sb = new Sandbox(disk.root);
    try {
      const config = sb.write(
        join(sb.codexHome, "config.toml"),
        '[mcp_servers.lemon]\ncommand = "x"\nargs = []\n',
      );
      expect(await label("codex", sb)).toBe(
        "Needs attention: the MCP registration in config.toml is missing or out of date",
      );
      await connectTool("codex", sb.plan());
      expect(await label("codex", sb)).toBe("Connected");
      sb.write(
        config,
        sb.read(config).replace("tool_timeout_sec = 86400\n", "tool_timeout_sec = 300\n"),
      );
      expect(await label("codex", sb)).toBe(
        "Needs attention: the MCP registration in config.toml is missing or out of date",
      );
      await connectTool("codex", sb.plan());
      rmSync(join(sb.codexHome, "skills"), { recursive: true });
      expect(await label("codex", sb)).toBe(
        "Needs attention: the instructions in SKILL.md are missing or changed",
      );
    } finally {
      sb.dispose();
    }
  });

  it("Cursor: no permission, no rule, no exclude line", async () => {
    const sb = new Sandbox(disk.root);
    try {
      sb.write(join(sb.ws, ".git", "HEAD"), "ref: refs/heads/main\n");
      await connectTool("cursor", sb.plan());
      expect(await label("cursor", sb)).toBe("Connected");
      const allow = join(sb.home, ".cursor", "cli-config.json");
      sb.write(allow, sb.read(allow).replace("Mcp(lemon:*)", "Mcp(other:*)"));
      expect(await label("cursor", sb)).toBe(
        "Needs attention: cli-config.json does not allow LEMON's tools",
      );
      await connectTool("cursor", sb.plan());
      rmSync(join(sb.ws, ".cursor", "rules", "lemon.mdc"));
      expect(await label("cursor", sb)).toBe(
        "Needs attention: the rule in lemon.mdc is missing or changed",
      );
    } finally {
      sb.dispose();
    }
  });

  it("an unreadable file needs attention, and the first problem is the reason", async () => {
    const sb = new Sandbox(disk.root);
    try {
      await connectTool("codex", sb.plan());
      sb.write(join(sb.codexHome, "hooks.json"), "{ nope");
      const status = await toolStatus(filesOf("codex", sb.plan()));
      expect(status).toMatchObject({ state: "needs-attention", file: "hooks.json" });
      expect(statusLabel(status)).toBe("Needs attention: hooks.json cannot be read");
      expect(statusOf([])).toEqual({ state: "not-connected" });
    } finally {
      sb.dispose();
    }
  });
});
