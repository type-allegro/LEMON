import { describe, expect, it, vi } from "vitest";
import {
  CURSOR_SPECS,
  connectCursor,
  cursorStatus,
  disconnectCursor,
  isCursorHandler,
} from "./cursor";

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Sandbox } from "./sandbox.test";
import { connectTool, disconnectTool } from "./run";
import { RULE_TEXT } from "./skills";
import { CURSOR_ALLOW, EXCLUDE_LINE, gitExcludeFile } from "./tools";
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

const ROOT = "/home/u/.local/share/lemon-vscode";

function connected(text: string | null = null, root = ROOT, platform: NodeJS.Platform = "linux") {
  const r = connectCursor(text, root, platform);
  if (!r.ok) throw new Error(r.reason);
  return r;
}

type Handler = Record<string, unknown>;
type File = { version?: number; hooks: Record<string, Handler[]> } & Record<string, unknown>;
const parse = (text: string) => JSON.parse(text) as File;

const handler = (phase: "pre" | "post"): Handler => ({
  command: `"${ROOT}/bin/lemon-host" record --root "${ROOT}" --source cursor --phase ${phase}`,
  timeout: 10,
});

describe("Cursor hooks", () => {
  it("writes version 1 and the nine hooks of section 4.6", () => {
    const doc = parse(connected().text);
    expect(doc.version).toBe(1);
    expect(Object.keys(doc.hooks)).toEqual(CURSOR_SPECS.map((s) => s.hook));
    expect(Object.keys(doc.hooks)).toEqual([
      "sessionStart",
      "beforeSubmitPrompt",
      "preToolUse",
      "afterFileEdit",
      "postToolUse",
      "postToolUseFailure",
      "afterAgentResponse",
      "stop",
      "sessionEnd",
    ]);
    for (const [hook, list] of Object.entries(doc.hooks)) {
      expect(list, hook).toEqual([handler(hook === "preToolUse" ? "pre" : "post")]);
    }
  });

  it("runs through PowerShell on Windows, with forward slashes and the .exe", () => {
    const root = "C:\\Users\\Ann Lee\\AppData\\Local\\lemon-vscode";
    const doc = parse(connected(null, root, "win32").text);
    expect(doc.hooks.stop?.[0]?.command).toBe(
      '& "C:/Users/Ann Lee/AppData/Local/lemon-vscode/bin/lemon-host.exe" record --root "C:/Users/Ann Lee/AppData/Local/lemon-vscode" --source cursor --phase post',
    );
    expect(doc.hooks.stop?.[0]?.timeout).toBe(10);
  });

  it("creates the file, and a second run changes nothing", () => {
    const first = connected(null);
    const again = connected(first.text);
    expect(again.changed).toBe(false);
    expect(again.text).toBe(first.text);
    expect(connected("").text).toBe(first.text);
  });

  it("keeps other keys, the version, other hooks and their order", () => {
    const user = {
      version: 1,
      extra: { a: 1 },
      hooks: {
        stop: [{ command: "./mine.sh" }],
        beforeShellExecution: [{ command: "./guard.sh", matcher: "rm" }],
      },
    };
    const r = connected(JSON.stringify(user));
    const doc = parse(r.text);
    expect(doc.extra).toEqual({ a: 1 });
    expect(doc.hooks.beforeShellExecution).toEqual(user.hooks.beforeShellExecution);
    expect(doc.hooks.stop).toEqual([{ command: "./mine.sh" }, handler("post")]);
    expect(connected(r.text).changed).toBe(false);
    // A version of the file is the person's.
    expect(parse(connected('{"version":2}').text).version).toBe(2);
  });

  it("replaces an earlier LEMON handler in place and never leaves two", () => {
    const old = (root: string) => ({
      command: `"${root}/bin/lemon-host" record --root "${root}" --source cursor --phase post`,
      timeout: 3,
    });
    const text = JSON.stringify({
      hooks: {
        stop: [{ command: "a.sh" }, old("/old"), { command: "b.sh" }, old("/older")],
      },
    });
    const doc = parse(connected(text).text);
    expect(doc.hooks.stop).toEqual([{ command: "a.sh" }, handler("post"), { command: "b.sh" }]);
  });

  it("recognizes a handler by its command line only", () => {
    expect(isCursorHandler(handler("post"))).toBe(true);
    expect(isCursorHandler({ command: "x record --root y --source cursor" })).toBe(true);
    expect(isCursorHandler({ command: "record --root y --source codex" })).toBe(false);
    expect(isCursorHandler({ command: "./stop.sh" })).toBe(false);
    expect(isCursorHandler({ commandWindows: "record --root y --source cursor" })).toBe(false);
    expect(isCursorHandler("record --root --source cursor")).toBe(false);
  });

  it("refuses invalid JSON and wrong shapes and writes nothing", () => {
    for (const bad of ["{ not json", "[]", "3", '{"hooks":"x"}', '{"hooks":{"stop":{}}}']) {
      expect(connectCursor(bad, ROOT, "linux").ok, bad).toBe(false);
      expect(disconnectCursor(bad).ok, bad).toBe(false);
    }
  });
});

describe("Disconnect Cursor", () => {
  it("removes exactly the LEMON handlers", () => {
    const user = {
      version: 1,
      hooks: { stop: [{ command: "./mine.sh" }], preToolUse: [{ command: "./pre.sh" }] },
    };
    const gone = disconnectCursor(connected(JSON.stringify(user)).text);
    if (!gone.ok) throw new Error(gone.reason);
    expect(gone.changed).toBe(true);
    expect(JSON.parse(gone.text)).toEqual(user);
  });

  it("leaves the version when it empties the hooks, and changes nothing twice", () => {
    const gone = disconnectCursor(connected().text);
    if (!gone.ok) throw new Error(gone.reason);
    expect(JSON.parse(gone.text)).toEqual({ version: 1 });
    const again = disconnectCursor(gone.text);
    expect(again.ok && again.changed).toBe(false);
    expect(again.ok && again.text).toBe(gone.text);
    const none = disconnectCursor(null);
    expect(none.ok && none.changed).toBe(false);
  });
});

describe("cursorStatus", () => {
  it("tells connected, none and invalid", () => {
    expect(cursorStatus(null)).toBe("none");
    expect(cursorStatus('{"version":1,"hooks":{"stop":[{"command":"a"}]}}')).toBe("none");
    expect(cursorStatus(connected().text)).toBe("connected");
    expect(cursorStatus("nope")).toBe("invalid");
  });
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
const forward = (path: string) => path.split("\\").join("/");

describe("connect cursor", () => {
  it("contributes the Connect commands with an English and a Korean title", () => {
    for (const id of ["lemon.connectCursor", "lemon.disconnectCursor"]) {
      const key = String(
        manifest.contributes.commands.find((c) => c.command === id)?.title,
      ).replace(/^%|%$/g, "");
      expect(nls("package.nls.json")[key], id).toMatch(/onnect/);
      expect(nls("package.nls.ko.json")[key], id).toContain("연결");
    }
  });

  it("registers the hooks, the MCP server, the permission, the rule and the git exclude line", async () => {
    const sb = new Sandbox(disk.root);
    try {
      mkdirSync(join(sb.ws, ".git", "info"), { recursive: true });
      expect((await connectTool("cursor", sb.plan())).ok).toBe(true);
      const bin = `${forward(sb.root)}/bin/lemon-host${process.platform === "win32" ? ".exe" : ""}`;
      expect(JSON.parse(sb.read(join(sb.home, ".cursor", "mcp.json")))).toEqual({
        mcpServers: { lemon: { command: bin, args: ["mcp", "--root", forward(sb.root)] } },
      });
      expect(JSON.parse(sb.read(join(sb.home, ".cursor", "cli-config.json")))).toEqual({
        permissions: { allow: [CURSOR_ALLOW] },
      });
      expect(CURSOR_ALLOW).toBe("Mcp(lemon:*)");
      expect(sb.read(join(sb.ws, ".cursor", "rules", "lemon.mdc"))).toBe(RULE_TEXT);
      expect(sb.read(join(sb.ws, ".git", "info", "exclude"))).toBe(EXCLUDE_LINE + "\n");
      expect(
        Object.keys(JSON.parse(sb.read(join(sb.home, ".cursor", "hooks.json"))).hooks),
      ).toHaveLength(9);
      await disconnectTool("cursor", sb.plan());
      expect(existsSync(join(sb.ws, ".git", "info", "exclude"))).toBe(false);
      expect(readdirSync(sb.home)).toEqual([]);
    } finally {
      sb.dispose();
    }
  });

  it("writes the exclude line into the common git folder of a linked worktree", async () => {
    const sb = new Sandbox(disk.root);
    try {
      const common = join(sb.base, "main", ".git");
      mkdirSync(join(common, "worktrees", "wt"), { recursive: true });
      sb.write(join(common, "worktrees", "wt", "commondir"), "../..\n");
      sb.write(join(sb.ws, ".git"), `gitdir: ${join(common, "worktrees", "wt")}\n`);
      await connectTool("cursor", sb.plan());
      expect(sb.read(join(common, "info", "exclude"))).toBe(EXCLUDE_LINE + "\n");
    } finally {
      sb.dispose();
    }
  });
});

/** Real repositories on the real disk: git itself says what the exclude line hides. */
describe("CN12: the git exclude line of a window on a folder inside a checkout", () => {
  const rule = "/app/.cursor/rules/lemon.mdc";

  /** A repository with app/ and web/, in the sandbox's workspace folder, whose path has a space. */
  function repository() {
    const sb = new Sandbox();
    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
        {
          cwd,
          encoding: "utf8",
          env: {
            ...process.env,
            GIT_CONFIG_GLOBAL: join(sb.base, "none"),
            GIT_CONFIG_NOSYSTEM: "1",
          },
        },
      );
    for (const dir of ["app", "web", "app/[slug]"]) sb.write(join(sb.ws, dir, "a.ts"), "x\n");
    git(sb.ws, "init", "--quiet", "--initial-branch=main");
    git(sb.ws, "add", ".");
    git(sb.ws, "commit", "--quiet", "-m", "First");
    const exclude = join(sb.ws, ".git", "info", "exclude");
    return {
      sb,
      exclude,
      worktree(name: string) {
        const path = join(sb.base, name);
        git(sb.ws, "worktree", "add", "--quiet", "-b", name, path);
        return path;
      },
      status: (top: string) => git(top, "status", "--porcelain", "--untracked-files=all").trim(),
      lines: () => sb.read(exclude).split("\n"),
    };
  }

  it("names the rule file from the top of the checkout, and Disconnect gives the bytes back", async () => {
    const { sb, exclude, status, lines } = repository();
    try {
      const before = sb.read(exclude);
      for (const [folder, line] of [
        [join(sb.ws, "app"), rule],
        // A folder name is no pattern.
        [join(sb.ws, "app", "[slug]"), "/app/\\[slug]/.cursor/rules/lemon.mdc"],
        [sb.ws, EXCLUDE_LINE],
      ] as const) {
        const plan = sb.plan({ workspace: folder });
        expect((await connectTool("cursor", plan)).ok).toBe(true);
        expect(existsSync(join(folder, ".cursor", "rules", "lemon.mdc"))).toBe(true);
        expect(lines()).toContain(line);
        expect(status(sb.ws)).toBe("");
        expect((await disconnectTool("cursor", plan)).notes).toEqual([]);
        expect(sb.read(exclude)).toBe(before);
        expect(status(sb.ws)).toBe("");
      }
    } finally {
      sb.dispose();
    }
  });

  it("does the same in a folder of a linked worktree, whose exclude file is the common one", async () => {
    const { sb, exclude, status, lines, worktree } = repository();
    try {
      const wt = worktree("wt");
      const before = sb.read(exclude);
      const plan = sb.plan({ workspace: join(wt, "app") });
      await connectTool("cursor", plan);
      expect(lines()).toContain(rule);
      expect([status(wt), status(sb.ws)]).toEqual(["", ""]);
      await disconnectTool("cursor", plan);
      expect(sb.read(exclude)).toBe(before);
      expect(status(wt)).toBe("");
    } finally {
      sb.dispose();
    }
  });

  it.each([
    ["the top", ""],
    ["another folder", "web"],
  ])("takes out the line Connect wrote when %s is open later", async (_name, later) => {
    const { sb, exclude } = repository();
    try {
      const before = sb.read(exclude);
      await connectTool("cursor", sb.plan({ workspace: join(sb.ws, "app") }));
      await disconnectTool("cursor", sb.plan({ workspace: join(sb.ws, later) }));
      expect(sb.read(exclude)).toBe(before);
      // Another program wrote to the file since: LEMON's line goes, and no other, not even the one
      // LEMON would write for the folder that is open now.
      const own = `${later && "/" + later}${EXCLUDE_LINE}`;
      sb.write(exclude, before + own + "\n");
      await connectTool("cursor", sb.plan({ workspace: join(sb.ws, "app") }));
      sb.write(exclude, sb.read(exclude) + "/notes.txt\n");
      await disconnectTool("cursor", sb.plan({ workspace: join(sb.ws, later) }));
      expect(sb.read(exclude)).toBe(before + own + "\n/notes.txt\n");
    } finally {
      sb.dispose();
    }
  });

  it("CN14: takes back the rule files the recorded lines name, in every folder that was connected", async () => {
    const { sb, exclude, status, worktree } = repository();
    try {
      const wt = worktree("wt");
      const before = sb.snapshot();
      const bytes = sb.read(exclude);
      const folders = [join(sb.ws, "app"), join(sb.ws, "app", "[slug]"), join(wt, "web")];
      // Another repository has its own line and its own record: this Disconnect is not about it.
      const other = sb.write(join(sb.base, "other", ".git", "HEAD"), "ref: refs/heads/main\n");
      const elsewhere = join(other, "..", "..");
      for (const workspace of [elsewhere, ...folders])
        expect((await connectTool("cursor", sb.plan({ workspace }))).ok).toBe(true);
      const result = await disconnectTool("cursor", sb.plan({ workspace: sb.ws }));
      expect(result.notes).toEqual([]);
      expect(result.changed).toEqual(
        expect.arrayContaining([
          "app/.cursor/rules/lemon.mdc",
          "app/[slug]/.cursor/rules/lemon.mdc",
          "web/.cursor/rules/lemon.mdc",
          "exclude",
        ]),
      );
      expect([status(sb.ws), status(wt)]).toEqual(["", ""]);
      for (const folder of folders) expect(existsSync(join(folder, ".cursor"))).toBe(false);
      expect(sb.read(exclude)).toBe(bytes);
      expect(sb.snapshot()).toEqual(before);
      expect(sb.read(join(elsewhere, ".cursor", "rules", "lemon.mdc"))).toBe(RULE_TEXT);
    } finally {
      sb.dispose();
    }
  });

  it("CN14: leaves a rule file alone that is not as Connect wrote it, or that Connect never wrote", async () => {
    const { sb, status } = repository();
    try {
      const own = sb.write(join(sb.ws, "web", ".cursor", "rules", "lemon.mdc"), "my rule\n");
      await connectTool("cursor", sb.plan({ workspace: join(sb.ws, "app") }));
      await connectTool("cursor", sb.plan({ workspace: sb.ws }));
      const changed = join(sb.ws, "app", ".cursor", "rules", "lemon.mdc");
      sb.write(changed, RULE_TEXT + "and mine\n");
      const result = await disconnectTool("cursor", sb.plan({ workspace: sb.ws }));
      expect(result.notes).toEqual([{ file: "app/.cursor/rules/lemon.mdc", kind: "left" }]);
      expect([sb.read(changed), sb.read(own)]).toEqual([RULE_TEXT + "and mine\n", "my rule\n"]);
      expect(existsSync(join(sb.ws, ".cursor"))).toBe(false);
      expect(status(sb.ws).split("\n").sort()).toEqual([
        "?? app/.cursor/rules/lemon.mdc",
        "?? web/.cursor/rules/lemon.mdc",
      ]);
    } finally {
      sb.dispose();
    }
  });

  it("finds no exclude file outside a repository", () => {
    const sb = new Sandbox();
    try {
      mkdirSync(join(sb.ws, "app"));
      // A .git folder without a HEAD above the opened folder is no repository to git.
      mkdirSync(join(sb.ws, ".git"));
      expect(gitExcludeFile(join(sb.ws, "app"))).toBeNull();
    } finally {
      sb.dispose();
    }
  });
});

describe("GR5 and GR6: no .grok file (EX2)", () => {
  it("leaves an existing .grok folder byte-identical through Connect and Disconnect", async () => {
    const sb = new Sandbox(disk.root);
    try {
      sb.write(join(sb.ws, ".grok", "hooks", "mine.json"), '{"hooks":{}}\r\n');
      sb.write(join(sb.ws, ".grok", "notes.md"), "keep");
      const before = sb.snapshot();
      await connectTool("cursor", sb.plan());
      const during = [...sb.snapshot().entries()].filter(([k]) => k.includes(".grok"));
      expect(during).toEqual([...before.entries()].filter(([k]) => k.includes(".grok")));
      await disconnectTool("cursor", sb.plan());
      expect(sb.snapshot()).toEqual(before);
    } finally {
      sb.dispose();
    }
  });

  it("creates no .grok file or folder in a workspace without one", async () => {
    const sb = new Sandbox(disk.root);
    try {
      await connectTool("cursor", sb.plan());
      expect([...sb.snapshot().keys()].filter((k) => k.includes(".grok"))).toEqual([]);
    } finally {
      sb.dispose();
    }
  });
});

describe("CN11: permissions.allow of cli-config.json", () => {
  it.each([
    [
      "other entries",
      '{\n  "permissions": {\n    "allow": ["Shell(ls)", "Read(**)"],\n    "deny": []\n  }\n}\n',
    ],
    ["no entry", '{\n  "version": 1\n}\n'],
    ["an empty list", '{ "permissions": { "allow": [] } }'],
    ["no file", null],
  ])("adds Mcp(lemon:*) once and removes it again (%s)", async (_name, original) => {
    const sb = new Sandbox(disk.root);
    try {
      const file = join(sb.home, ".cursor", "cli-config.json");
      if (original !== null) sb.write(file, original);
      const before = sb.snapshot();
      await connectTool("cursor", sb.plan());
      await connectTool("cursor", sb.plan());
      const allow = JSON.parse(sb.read(file)).permissions.allow as string[];
      expect(allow.filter((e) => e === CURSOR_ALLOW)).toHaveLength(1);
      const others = original === null ? [] : (JSON.parse(original).permissions?.allow ?? []);
      expect(allow.filter((e) => e !== CURSOR_ALLOW)).toEqual(others);
      // With the file as Connect left it, the bytes come back.
      const clean = await disconnectTool("cursor", sb.plan());
      expect(clean.notes).toEqual([]);
      expect(sb.snapshot()).toEqual(before);
      // Another program edits the file after Connect: only LEMON's element goes.
      await connectTool("cursor", sb.plan());
      sb.write(file, sb.read(file).replace(/\r?\n?}\s*$/, ',\n"model":"x"\n}'));
      const out = await disconnectTool("cursor", sb.plan());
      expect(out.notes).toContainEqual({ file: "cli-config.json", kind: "removed" });
      const left = JSON.parse(sb.read(file));
      expect(left.permissions?.allow ?? []).toEqual(others);
      expect(left.model).toBe("x");
    } finally {
      sb.dispose();
    }
  });
});
