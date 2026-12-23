// The instructions Connect writes (docs/extension.md section 10.6, M16) and the Codex side of
// Connect (section 4.14), for each outcome of experiment EX3.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test";
import { CODEX_SPECS } from "./codex";
import { connectTool, disconnectTool } from "./run";
import {
  BLOCK_END,
  BLOCK_START,
  BLOCK_TEXT,
  CODEX_OUTCOME,
  RULE_TEXT,
  SKILL_BODY,
  SKILL_TEXT,
} from "./skills";
import { TOML_NOTE, parseToml } from "./toml";

const contract = readFileSync(join(process.cwd(), "docs", "extension.md"), "utf8");
const fence = /```markdown\n(---\nname: lemon\n[\s\S]*?)\n```\n/.exec(contract);
const forward = (path: string) => path.split("\\").join("/");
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

describe("connect skills", () => {
  it("contributes the Codex Connect commands with an English and a Korean title", () => {
    for (const id of ["lemon.connectCodex", "lemon.disconnectCodex"]) {
      const key = String(
        manifest.contributes.commands.find((c) => c.command === id)?.title,
      ).replace(/^%|%$/g, "");
      expect(nls("package.nls.json")[key], id).toMatch(/onnect/);
      expect(nls("package.nls.ko.json")[key], id).toContain("연결");
    }
  });
});

describe("M16: the text", () => {
  it("is the text of section 10.6 byte for byte", () => {
    expect(fence).not.toBeNull();
    expect(SKILL_TEXT).toBe((fence as RegExpExecArray)[1] + "\n");
    expect(
      SKILL_TEXT.startsWith("---\nname: lemon\ndescription: Report your plan, steps, assumptions"),
    ).toBe(true);
    expect(SKILL_TEXT.endsWith("- Never call `request_approval` yourself.\n")).toBe(true);
  });

  it("gives Cursor a rule with its own front matter and the text without the skill's", () => {
    expect(
      RULE_TEXT.startsWith(
        "---\ndescription: Report plans, steps, assumptions and questions to LEMON\nalwaysApply: true\n---\n",
      ),
    ).toBe(true);
    expect(RULE_TEXT.slice(RULE_TEXT.indexOf("# LEMON"))).toBe(
      SKILL_TEXT.slice(SKILL_TEXT.indexOf("# LEMON")),
    );
    expect(RULE_TEXT).not.toContain("name: lemon");
    expect(SKILL_BODY.startsWith("\n# LEMON\n")).toBe(true);
  });

  it("gives AGENTS.md the text without front matter between the marker lines", () => {
    expect(BLOCK_TEXT.startsWith(`${BLOCK_START}\n# LEMON\n`)).toBe(true);
    expect(BLOCK_TEXT.endsWith(`${BLOCK_END}\n`)).toBe(true);
    expect(BLOCK_TEXT).not.toContain("name: lemon");
  });
});

describe("M16: Claude Code", () => {
  it("writes the skill at ~/.claude/skills/lemon/SKILL.md and Disconnect removes it", async () => {
    const sb = new Sandbox();
    try {
      await connectTool("claude-code", sb.plan());
      const skill = join(sb.home, ".claude", "skills", "lemon", "SKILL.md");
      expect(sb.read(skill)).toBe(SKILL_TEXT);
      await disconnectTool("claude-code", sb.plan());
      expect(existsSync(skill)).toBe(false);
      expect(existsSync(join(sb.home, ".claude"))).toBe(false);
    } finally {
      sb.dispose();
    }
  });

  it("keeps an existing skill file byte-identical after Disconnect", async () => {
    const sb = new Sandbox();
    try {
      const skill = sb.write(join(sb.home, ".claude", "skills", "lemon", "SKILL.md"), "# mine\r\n");
      await connectTool("claude-code", sb.plan());
      expect(sb.read(skill)).toBe(SKILL_TEXT);
      await disconnectTool("claude-code", sb.plan());
      expect(sb.read(skill)).toBe("# mine\r\n");
    } finally {
      sb.dispose();
    }
  });
});

describe("M16: Codex, each outcome of EX3", () => {
  it("records outcome A of EX3: $CODEX_HOME/skills/lemon/SKILL.md is listed by skills/list", () => {
    expect(CODEX_OUTCOME).toBe("A");
  });

  it("outcome A writes $CODEX_HOME/skills/lemon/SKILL.md", async () => {
    const sb = new Sandbox();
    try {
      const before = sb.snapshot();
      await connectTool("codex", sb.plan({ codexOutcome: "A" }));
      expect(sb.read(join(sb.codexHome, "skills", "lemon", "SKILL.md"))).toBe(SKILL_TEXT);
      await disconnectTool("codex", sb.plan({ codexOutcome: "A" }));
      expect(sb.snapshot()).toEqual(before);
    } finally {
      sb.dispose();
    }
  });

  it("outcome B writes ~/.agents/skills/lemon/SKILL.md", async () => {
    const sb = new Sandbox();
    try {
      const before = sb.snapshot();
      await connectTool("codex", sb.plan({ codexOutcome: "B" }));
      expect(sb.read(join(sb.home, ".agents", "skills", "lemon", "SKILL.md"))).toBe(SKILL_TEXT);
      expect(existsSync(join(sb.codexHome, "skills"))).toBe(false);
      await disconnectTool("codex", sb.plan({ codexOutcome: "B" }));
      expect(sb.snapshot()).toEqual(before);
    } finally {
      sb.dispose();
    }
  });

  it("outcome C appends the block to AGENTS.md, and Disconnect removes just the block", async () => {
    const sb = new Sandbox();
    try {
      const agents = sb.write(join(sb.codexHome, "AGENTS.md"), "# My rules\r\n\r\nBe kind.\r\n");
      const before = sb.snapshot();
      await connectTool("codex", sb.plan({ codexOutcome: "C" }));
      const now = sb.read(agents);
      expect(
        now.startsWith("# My rules\r\n\r\nBe kind.\r\n\r\n<!-- LEMON start -->\r\n# LEMON\r\n"),
      ).toBe(true);
      expect(now.endsWith("<!-- LEMON end -->\r\n")).toBe(true);
      expect(existsSync(join(sb.codexHome, "skills"))).toBe(false);
      // A second Connect changes nothing.
      const again = await connectTool("codex", sb.plan({ codexOutcome: "C" }));
      expect(again).toEqual({ ok: true, changed: [] });
      expect(sb.read(agents)).toBe(now);
      await disconnectTool("codex", sb.plan({ codexOutcome: "C" }));
      expect(sb.snapshot()).toEqual(before);
      // After another program added text, only the block goes.
      await connectTool("codex", sb.plan({ codexOutcome: "C" }));
      sb.write(agents, sb.read(agents) + "\r\nAnd be brief.\r\n");
      const out = await disconnectTool("codex", sb.plan({ codexOutcome: "C" }));
      expect(out.notes).toContainEqual({ file: "AGENTS.md", kind: "removed" });
      expect(sb.read(agents)).toBe("# My rules\r\n\r\nBe kind.\r\n\r\nAnd be brief.\r\n");
    } finally {
      sb.dispose();
    }
  });

  it("creates AGENTS.md when it is missing and deletes it again", async () => {
    const sb = new Sandbox();
    try {
      const before = sb.snapshot();
      await connectTool("codex", sb.plan({ codexOutcome: "C" }));
      expect(sb.read(join(sb.codexHome, "AGENTS.md"))).toBe(BLOCK_TEXT);
      await disconnectTool("codex", sb.plan({ codexOutcome: "C" }));
      expect(sb.snapshot()).toEqual(before);
    } finally {
      sb.dispose();
    }
  });
});

describe("Codex registration (section 4.14)", () => {
  it("adds [mcp_servers.lemon] after one blank line and the LEMON note, with the timeouts of EX7", async () => {
    const sb = new Sandbox();
    try {
      const config = sb.write(join(sb.codexHome, "config.toml"), 'model = "x"\n');
      await connectTool("codex", sb.plan());
      const bin = `${forward(sb.root)}/bin/lemon-host${process.platform === "win32" ? ".exe" : ""}`;
      expect(sb.read(config)).toBe(
        `model = "x"\n\n${TOML_NOTE}\n[mcp_servers.lemon]\ncommand = ${JSON.stringify(bin)}\nargs = ["mcp", "--root", ${JSON.stringify(forward(sb.root))}]\nstartup_timeout_sec = 10\ntool_timeout_sec = 86400\n`,
      );
      expect(parseToml(sb.read(config))).not.toBeNull();
    } finally {
      sb.dispose();
    }
  });

  it("writes the hooks of contract 2: no PreToolUse matcher, SessionEnd synchronous with timeout 3", async () => {
    const sb = new Sandbox();
    try {
      await connectTool("codex", sb.plan());
      const hooks = JSON.parse(sb.read(join(sb.codexHome, "hooks.json"))).hooks;
      expect(Object.keys(hooks)).toEqual(CODEX_SPECS.map((s) => s.event));
      expect(hooks.PreToolUse).toHaveLength(1);
      expect("matcher" in hooks.PreToolUse[0]).toBe(false);
      const end = hooks.SessionEnd[0].hooks[0];
      expect([end.timeout, "async" in end]).toEqual([3, false]);
      const pre = hooks.PreToolUse[0].hooks[0];
      expect(pre.command).toContain("--source codex --phase pre");
      expect(pre.commandWindows.startsWith("& ")).toBe(true);
      expect(pre.timeout).toBe(10);
    } finally {
      sb.dispose();
    }
  });

  it("rewrites a table that holds an old path, and Disconnect leaves no table of LEMON", async () => {
    const sb = new Sandbox();
    try {
      const old =
        '[mcp_servers.lemon]\ncommand = "/old/lemon-host"\nargs = ["mcp", "--root", "/old"]\n';
      const config = sb.write(join(sb.codexHome, "config.toml"), old + "\n[other]\nx = 1\n");
      await connectTool("codex", sb.plan());
      const now = sb.read(config);
      expect(now).toContain("tool_timeout_sec = 86400");
      expect(now).not.toContain("/old");
      expect(now.endsWith("\n[other]\nx = 1\n")).toBe(true);
      await disconnectTool("codex", sb.plan());
      // The old table was LEMON's too, of a root it no longer has (section 4.14).
      expect(sb.read(config)).toBe("\n[other]\nx = 1\n");
    } finally {
      sb.dispose();
    }
  });
});
