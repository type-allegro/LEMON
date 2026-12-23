import { describe, expect, it } from "vitest";
import {
  HOOK_SPECS,
  claudeStatus,
  connectHooks,
  disconnectHooks,
  hookArgs,
  hookBinary,
  isLemonCommand,
  isLemonHook,
  shouldOfferConnect,
} from "./hooks";

const ROOT = "/home/u/.local/share/lemon-vscode";

function connected(text: string | null = null, root = ROOT, platform: NodeJS.Platform = "linux") {
  const r = connectHooks(text, root, platform);
  if (!r.ok) throw new Error(r.reason);
  return r;
}

/** The hook Connect writes, in exec form. */
const lemonHook = (root: string, phase: "pre" | "post", extra: Record<string, unknown> = {}) => ({
  type: "command",
  command: hookBinary(root, "linux"),
  args: hookArgs(root, phase),
  timeout: 10,
  ...extra,
});

/** The shell form that earlier versions wrote. */
const shellHook = (root: string) => ({
  type: "command",
  command: `"${root}/bin/lemon-host" record --root "${root}" --source claude-code --phase post`,
});

describe("hook commands", () => {
  it("runs the stable bin path in exec form, with forward slashes", () => {
    expect(hookBinary(ROOT, "linux")).toBe(`${ROOT}/bin/lemon-host`);
    expect(hookArgs(ROOT, "post")).toEqual([
      "record",
      "--root",
      ROOT,
      "--source",
      "claude-code",
      "--phase",
      "post",
    ]);
  });

  it("turns Windows paths into forward slashes and names the .exe, spaces untouched", () => {
    const root = "C:\\Users\\Ann Lee\\AppData\\Local\\lemon-vscode\\";
    expect(hookBinary(root, "win32")).toBe(
      "C:/Users/Ann Lee/AppData/Local/lemon-vscode/bin/lemon-host.exe",
    );
    expect(hookArgs(root, "pre")).toEqual([
      "record",
      "--root",
      "C:/Users/Ann Lee/AppData/Local/lemon-vscode",
      "--source",
      "claude-code",
      "--phase",
      "pre",
    ]);
  });

  it("recognizes LEMON hooks only, in exec form and in the earlier shell form", () => {
    expect(isLemonHook(lemonHook(ROOT, "post"))).toBe(true);
    expect(isLemonHook({ ...lemonHook(ROOT, "post"), command: "C:/x/bin/lemon-host.exe" })).toBe(
      true,
    );
    expect(isLemonHook(shellHook(ROOT))).toBe(true);
    expect(
      isLemonHook({ type: "command", command: "/x/other", args: ["record", "claude-code"] }),
    ).toBe(false);
    expect(
      isLemonHook({ type: "command", command: "/x/lemon-host", args: ["record", "codex"] }),
    ).toBe(false);
    expect(isLemonHook({ type: "command", command: "echo record --root x" })).toBe(false);
    expect(isLemonCommand("lemon-host record --root a --source codex")).toBe(false);
    expect(isLemonCommand(42)).toBe(false);
    expect(isLemonHook(42)).toBe(false);
  });
});

describe("connect", () => {
  it("creates the seven hooks of section 4.2", () => {
    const { text, changed } = connected(null);
    expect(changed).toBe(true);
    const hooks = JSON.parse(text).hooks as Record<
      string,
      { matcher?: string; hooks: Record<string, unknown>[] }[]
    >;
    expect(Object.keys(hooks)).toEqual(HOOK_SPECS.map((s) => s.event));
    expect(Object.keys(hooks)).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "PostToolUseFailure",
      "Stop",
      "SessionEnd",
    ]);
    expect(hooks.PreToolUse?.[0]?.matcher).toBe("*");
    expect(hooks.PreToolUse?.[0]?.hooks[0]).toEqual(lemonHook(ROOT, "pre"));
    expect(hooks.PostToolUse?.[0]?.matcher).toBe("*");
    expect(hooks.PostToolUseFailure?.[0]).toEqual({
      matcher: "*",
      hooks: [lemonHook(ROOT, "post", { async: true })],
    });
    // SessionStart is synchronous: its stdout carries the decisions of section 4.7.
    expect(hooks.SessionStart?.[0]).toEqual({ hooks: [lemonHook(ROOT, "post")] });
    expect(hooks.SessionStart?.[0]?.hooks[0]).not.toHaveProperty("async");
    expect(HOOK_SPECS.filter((s) => !s.async).map((s) => s.event)).toEqual([
      "SessionStart",
      "PreToolUse",
    ]);
    expect("matcher" in (hooks.Stop?.[0] ?? {})).toBe(false);
    expect(text.endsWith("\n")).toBe(true);
  });

  it("is idempotent: the second run changes nothing", () => {
    const first = connected(null);
    const second = connected(first.text);
    expect(second.changed).toBe(false);
    expect(second.text).toBe(first.text);
  });

  it("stays idempotent when the user adds a hook after ours", () => {
    const first = connected(null);
    const doc = JSON.parse(first.text);
    doc.hooks.Stop.push({ hooks: [{ type: "command", command: "echo done" }] });
    const text = JSON.stringify(doc, null, 2) + "\n";
    const second = connected(text);
    expect(second.changed).toBe(false);
    expect(second.text).toBe(text);
  });

  it("keeps other keys and other hooks, in order", () => {
    const existing = JSON.stringify({
      permissions: { allow: ["Bash(npm test)"] },
      env: { A: "1" },
      hooks: {
        PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "my-audit" }] }],
        Notification: [{ hooks: [{ type: "command", command: "notify" }] }],
      },
    });
    const { text } = connected(existing);
    const doc = JSON.parse(text);
    expect(doc.permissions).toEqual({ allow: ["Bash(npm test)"] });
    expect(doc.env).toEqual({ A: "1" });
    expect(doc.hooks.Notification).toEqual([{ hooks: [{ type: "command", command: "notify" }] }]);
    expect(doc.hooks.PostToolUse).toHaveLength(2);
    expect(doc.hooks.PostToolUse[0].hooks[0].command).toBe("my-audit");
    expect(isLemonHook(doc.hooks.PostToolUse[1].hooks[0])).toBe(true);
  });

  it("separates a LEMON hook that shares an entry with another hook", () => {
    const mixed = {
      hooks: {
        Stop: [
          {
            hooks: [{ type: "command", command: "echo hi" }, lemonHook("/old/root", "post")],
          },
        ],
      },
    };
    const { text } = connected(JSON.stringify(mixed));
    const stop = JSON.parse(text).hooks.Stop;
    expect(stop).toHaveLength(2);
    expect(stop[0].hooks).toEqual([{ type: "command", command: "echo hi" }]);
    expect(stop[1].hooks[0]).toEqual(lemonHook(ROOT, "post", { async: true }));
  });

  it("replaces the shell form of an earlier version with exec form, in place", () => {
    const earlier = { hooks: { Stop: [{ hooks: [{ ...shellHook("/old/root"), timeout: 10 }] }] } };
    const { text, changed } = connected(JSON.stringify(earlier));
    expect(changed).toBe(true);
    const stop = JSON.parse(text).hooks.Stop;
    expect(stop).toEqual([{ hooks: [lemonHook(ROOT, "post", { async: true })] }]);
    expect(text).not.toContain("record --root");
  });

  it("turns an earlier asynchronous SessionStart into the synchronous one, in place", () => {
    const user = { hooks: [{ type: "command", command: "echo before" }] };
    const earlier = {
      hooks: {
        SessionStart: [
          user,
          { hooks: [lemonHook("/old/root", "post", { async: true })] },
          { hooks: [{ type: "command", command: "echo after" }] },
        ],
      },
    };
    const { text, changed } = connected(JSON.stringify(earlier));
    expect(changed).toBe(true);
    const start = JSON.parse(text).hooks.SessionStart;
    expect(start).toEqual([
      user,
      { hooks: [lemonHook(ROOT, "post")] },
      { hooks: [{ type: "command", command: "echo after" }] },
    ]);
    expect(JSON.stringify(start)).not.toContain("async");
    // A second Connect changes nothing.
    expect(connected(text).changed).toBe(false);
  });

  it("updates the path of an older LEMON entry in place", () => {
    const old = connected(null, "/old/root").text;
    const { text, changed } = connected(old, ROOT);
    expect(changed).toBe(true);
    expect(text).not.toContain("/old/root");
    expect(JSON.parse(text).hooks.Stop).toHaveLength(1);
  });

  it("refuses a file that is not valid JSON and changes nothing", () => {
    const r = connectHooks("{ not json", ROOT, "linux");
    expect(r).toEqual({ ok: false, reason: "The file is not valid JSON." });
    expect(connectHooks("[1]", ROOT, "linux").ok).toBe(false);
    expect(connectHooks('{"hooks": 3}', ROOT, "linux").ok).toBe(false);
    expect(connectHooks('{"hooks": {"Stop": {}}}', ROOT, "linux").ok).toBe(false);
  });

  it("treats an empty file as an empty object", () => {
    const r = connected("  \n");
    expect(JSON.parse(r.text).hooks.Stop).toHaveLength(1);
  });
});

describe("disconnect", () => {
  it("removes exactly the LEMON hooks and what they leave empty", () => {
    const user = {
      model: "x",
      hooks: {
        PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "my-audit" }] }],
      },
    };
    const withLemon = connected(JSON.stringify(user)).text;
    const r = disconnectHooks(withLemon);
    if (!r.ok) throw new Error(r.reason);
    expect(r.changed).toBe(true);
    expect(JSON.parse(r.text)).toEqual(user);
  });

  it("drops the hooks key when nothing else is left", () => {
    const r = disconnectHooks(connected(JSON.stringify({ model: "x" })).text);
    if (!r.ok) throw new Error(r.reason);
    expect(JSON.parse(r.text)).toEqual({ model: "x" });
  });

  it("keeps a user hook that shares an entry with ours", () => {
    const mixed = {
      hooks: {
        Stop: [
          {
            hooks: [
              { type: "command", command: "echo hi" },
              lemonHook(ROOT, "post"),
              shellHook("/old/root"),
            ],
          },
        ],
      },
    };
    const r = disconnectHooks(JSON.stringify(mixed));
    if (!r.ok) throw new Error(r.reason);
    expect(JSON.parse(r.text).hooks.Stop).toEqual([
      { hooks: [{ type: "command", command: "echo hi" }] },
    ]);
  });

  it("changes nothing when there is nothing to remove, and refuses invalid JSON", () => {
    const text = '{"a":1}';
    const r = disconnectHooks(text);
    expect(r).toEqual({ ok: true, text, changed: false });
    expect(disconnectHooks("nope").ok).toBe(false);
  });
});

describe("first run", () => {
  it("reads the status of a settings file", () => {
    expect(claudeStatus(null)).toBe("none");
    expect(claudeStatus('{"hooks":{}}')).toBe("none");
    expect(claudeStatus(connected(null).text)).toBe("connected");
    expect(claudeStatus("{")).toBe("invalid");
  });

  it("offers Connect once: only without a hook and without Not now", () => {
    expect(shouldOfferConnect("none", false)).toBe(true);
    expect(shouldOfferConnect("none", true)).toBe(false);
    expect(shouldOfferConnect("connected", false)).toBe(false);
    expect(shouldOfferConnect("invalid", false)).toBe(false);
  });
});

describe("the table of contract 2", () => {
  it("matches every tool in PreToolUse, so the control answer reaches the agent (section 4.13)", () => {
    expect(HOOK_SPECS.find((s) => s.event === "PreToolUse")).toEqual({
      event: "PreToolUse",
      matcher: "*",
      phase: "pre",
      async: false,
    });
  });
});
