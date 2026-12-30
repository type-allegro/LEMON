// The entries of Claude Code in its settings (docs/desktop.md sections 4.1 and 4.4).
import { describe, expect, it } from "vitest";
import { hostOf } from "./command.ts";
import { claudeSettingsSpec } from "./hooks.ts";
import { SpliceError } from "./jsonc.ts";

const ROOT = "/home/u/.local/share/lemonade";
const BIN = `${ROOT}/bin/lemonade-host`;

const spec = (root = ROOT) => claudeSettingsSpec("/x/settings.json", hostOf(root, "linux"));
const connected = (text: string | null = null, root = ROOT) => spec(root).connect(text, null).text;
const disconnected = (text: string) => spec().undo(text, null);

type Group = { matcher?: string; hooks: Record<string, unknown>[] };
const hooksOf = (text: string) => JSON.parse(text).hooks as Record<string, Group[]>;

/** The hook Connect writes, in exec form. */
const own = (timeout: number, root = ROOT) => ({
  type: "command",
  command: `${root}/bin/lemonade-host`,
  args: ["hook", "claude-code"],
  timeout,
});

/** The shell form, which a person or an earlier version can have written. */
const shellHook = (root: string) => ({
  type: "command",
  command: `"${root}/bin/lemonade-host" hook claude-code --root "${root}"`,
});

describe("connect", () => {
  it("creates the five hooks of section 4.4 and allows LEMON's own tools", () => {
    const text = connected();
    expect(JSON.parse(text)).toEqual({
      hooks: {
        UserPromptExpansion: [{ matcher: "lemon", hooks: [own(10)] }],
        PermissionRequest: [{ hooks: [own(86400)] }],
        PreToolUse: [{ hooks: [own(10)] }],
        SessionStart: [{ hooks: [own(10)] }],
        SessionEnd: [{ hooks: [own(5)] }],
      },
      permissions: { allow: ["mcp__lemonade"] },
    });
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).not.toContain("ExitPlanMode");
  });

  it("is idempotent: the second run changes nothing", () => {
    const first = connected();
    expect(connected(first)).toBe(first);
  });

  it("stays idempotent when the person adds a hook after ours", () => {
    const doc = JSON.parse(connected());
    doc.hooks.SessionEnd.push({ hooks: [{ type: "command", command: "echo done" }] });
    const text = JSON.stringify(doc, null, 2) + "\n";
    expect(connected(text)).toBe(text);
  });

  it("keeps other keys and other hooks, in order", () => {
    const doc = JSON.parse(
      connected(
        JSON.stringify({
          permissions: { allow: ["Bash(npm test)"], deny: ["Read(./.env)"] },
          env: { A: "1" },
          hooks: {
            SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "mine" }] }],
            Notification: [{ hooks: [{ type: "command", command: "notify" }] }],
          },
        }),
      ),
    );
    expect(doc.permissions).toEqual({
      allow: ["Bash(npm test)", "mcp__lemonade"],
      deny: ["Read(./.env)"],
    });
    expect(doc.env).toEqual({ A: "1" });
    expect(doc.hooks.Notification).toEqual([{ hooks: [{ type: "command", command: "notify" }] }]);
    expect(doc.hooks.SessionStart).toEqual([
      { matcher: "startup", hooks: [{ type: "command", command: "mine" }] },
      { hooks: [own(10)] },
    ]);
  });

  it("renews an old hook of LEMON in a group it shares, in its place", () => {
    const before = { type: "command", command: "echo hi" };
    const after = { type: "command", command: "echo bye" };
    const mixed = { hooks: { SessionEnd: [{ hooks: [before, shellHook("/old"), after] }] } };
    const text = connected(JSON.stringify(mixed));
    expect(hooksOf(text).SessionEnd).toEqual([{ hooks: [before, own(5), after] }]);
    expect(connected(text)).toBe(text);
  });

  it("takes it out of a shared group whose matcher does not fit", () => {
    const mine = { type: "command", command: "echo hi" };
    const mixed = { hooks: { PermissionRequest: [{ matcher: "Bash", hooks: [mine, own(1)] }] } };
    expect(hooksOf(connected(JSON.stringify(mixed))).PermissionRequest).toEqual([
      { matcher: "Bash", hooks: [mine] },
      { hooks: [own(86400)] },
    ]);
  });

  it("replaces the entry of an older version in place, and never leaves two", () => {
    const user = { hooks: [{ type: "command", command: "echo before" }] };
    const last = { hooks: [{ type: "command", command: "echo after" }] };
    const old = { matcher: "resume", hooks: [{ ...shellHook("/old"), timeout: 99, async: true }] };
    const text = connected(JSON.stringify({ hooks: { SessionStart: [user, old, last, old] } }));
    expect(hooksOf(text).SessionStart).toEqual([user, { hooks: [own(10)] }, last]);
    expect(text).not.toContain("/old");
  });

  it("updates the path of another root in place", () => {
    const text = connected(connected(null, "/old/root"));
    expect(text).toBe(connected());
    expect(text).toContain(BIN);
  });

  it("refuses a file that is not valid JSON or has another shape", () => {
    for (const bad of [
      "{ not json",
      "[1]",
      '{"hooks": 3}',
      '{"hooks": {"SessionEnd": {}}}',
      '{"permissions": []}',
      '{"permissions": {"allow": "all"}}',
    ])
      expect(() => connected(bad), bad).toThrow(SpliceError);
  });

  it("treats an empty file as an empty object, also one with a byte order mark", () => {
    for (const empty of ["", "  \n", "\ufeff"])
      expect(hooksOf(connected(empty)).SessionEnd).toHaveLength(1);
  });

  it("keeps the comments of settings.json", () => {
    const text = '{\n  // which model\n  "model": "x", /* why */\n  "hooks": {}\n}\n';
    const now = connected(text);
    expect(now).toContain("// which model\n");
    expect(now).toContain('"model": "x", /* why */\n');
    expect(disconnected(now)).toContain('// which model\n  "model": "x"');
  });
});

describe("disconnect", () => {
  it("removes exactly the LEMON hooks and what they leave empty", () => {
    const user = {
      model: "x",
      hooks: {
        SessionEnd: [{ matcher: "clear", hooks: [{ type: "command", command: "my-audit" }] }],
      },
    };
    expect(JSON.parse(disconnected(connected(JSON.stringify(user))))).toEqual(user);
  });

  it("drops the hooks and the permissions when nothing else is left in them", () => {
    expect(JSON.parse(disconnected(connected('{"model":"x"}')))).toEqual({ model: "x" });
  });

  it("keeps a hook of the person that shares an entry with ours", () => {
    const mine = { type: "command", command: "echo hi" };
    const mixed = { hooks: { SessionEnd: [{ hooks: [mine, own(5), shellHook("/old")] }] } };
    expect(JSON.parse(disconnected(JSON.stringify(mixed)))).toEqual({
      hooks: { SessionEnd: [{ hooks: [mine] }] },
    });
  });

  it("leaves the entries of the published extension alone", () => {
    const theirs = {
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: "command",
                command: "/home/u/.local/share/lemon/bin/lemon-host",
                args: ["record", "--root", "/r", "--source", "claude-code", "--phase", "post"],
              },
            ],
          },
        ],
      },
    };
    const text = JSON.stringify(theirs);
    expect(disconnected(text)).toBe(text);
    expect(JSON.parse(disconnected(connected(text)))).toEqual(theirs);
  });

  it("changes nothing when there is nothing to remove, and refuses invalid JSON", () => {
    for (const text of ['{"a":1}', '{"hooks":{}}', '{"permissions":{"allow":[]}}'])
      expect(disconnected(text)).toBe(text);
    expect(() => disconnected("nope")).toThrow(SpliceError);
  });
});

describe("how the entries stand", () => {
  const states = (text: string | null) =>
    spec()
      .inspect(text, null)
      .map(({ state }) => state);

  it("tells absent, connected, changed and one that cannot be read", () => {
    expect(new Set(states(null))).toEqual(new Set(["absent"]));
    expect(new Set(states('{"hooks":{}}'))).toEqual(new Set(["absent"]));
    expect(new Set(states(connected()))).toEqual(new Set(["ok"]));
    expect(states(connected().replace('"mcp__lemonade"', ""))).toEqual([
      "ok",
      "ok",
      "ok",
      "ok",
      "ok",
      "changed",
    ]);
    expect(states(connected(null, "/old"))).toContain("older");
    expect(() => states("{")).toThrow(SpliceError);
  });
});
