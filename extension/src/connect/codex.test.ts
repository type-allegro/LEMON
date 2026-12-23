import { describe, expect, it } from "vitest";
import { CODEX_SPECS, codexStatus, connectCodex, disconnectCodex, isCodexHandler } from "./codex";

const ROOT = "/home/u/.local/share/lemon-vscode";

function connected(text: string | null = null, root = ROOT, platform: NodeJS.Platform = "linux") {
  const r = connectCodex(text, root, platform);
  if (!r.ok) throw new Error(r.reason);
  return r;
}

type Handler = Record<string, unknown>;
type Group = { matcher?: string; hooks: Handler[] };
const parse = (text: string) =>
  JSON.parse(text) as { hooks: Record<string, Group[]> } & Record<string, unknown>;

const handler = (phase: "pre" | "post", extra: Handler = {}): Handler => ({
  type: "command",
  command: `"${ROOT}/bin/lemon-host" record --root "${ROOT}" --source codex --phase ${phase}`,
  commandWindows: `& "${ROOT}/bin/lemon-host" record --root "${ROOT}" --source codex --phase ${phase}`,
  timeout: 10,
  ...extra,
});

describe("Codex handlers", () => {
  it("limits SessionEnd to the 3 s Codex allows, and keeps it synchronous", () => {
    const doc = parse(connected().text);
    expect(doc.hooks.SessionEnd?.[0]?.hooks[0]).toEqual(handler("post", { timeout: 3 }));
  });

  it("writes the table of section 4.5", () => {
    const doc = parse(connected().text);
    expect(Object.keys(doc.hooks)).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "Stop",
      "SessionEnd",
    ]);
    const shape = Object.fromEntries(
      Object.entries(doc.hooks).map(([event, groups]) => [
        event,
        [groups.length, groups[0]?.matcher ?? null, groups[0]?.hooks[0]?.async ?? false],
      ]),
    );
    expect(shape).toEqual({
      SessionStart: [1, null, false],
      UserPromptSubmit: [1, null, true],
      PreToolUse: [1, null, false],
      PostToolUse: [1, null, true],
      Stop: [1, null, true],
      SessionEnd: [1, null, false],
    });
    expect(CODEX_SPECS).toHaveLength(6);
  });

  it("names the stable binary with quotes, the phase, a timeout and a PowerShell form", () => {
    const doc = parse(connected().text);
    expect(doc.hooks.PreToolUse?.[0]?.hooks[0]).toEqual(handler("pre"));
    expect(doc.hooks.Stop?.[0]?.hooks[0]).toEqual(handler("post", { async: true }));
    expect(doc.hooks.SessionStart?.[0]?.hooks[0]).toEqual(handler("post"));
  });

  it("uses forward slashes and the .exe on Windows, spaces untouched", () => {
    const root = "C:\\Users\\Ann Lee\\AppData\\Local\\lemon-vscode\\";
    const doc = parse(connected(null, root, "win32").text);
    const h = doc.hooks.UserPromptSubmit?.[0]?.hooks[0];
    const bin = "C:/Users/Ann Lee/AppData/Local/lemon-vscode/bin/lemon-host.exe";
    const base = "C:/Users/Ann Lee/AppData/Local/lemon-vscode";
    expect(h?.command).toBe(`"${bin}" record --root "${base}" --source codex --phase post`);
    expect(h?.commandWindows).toBe(
      `& "${bin}" record --root "${base}" --source codex --phase post`,
    );
  });

  it("escapes what a shell would expand inside double quotes", () => {
    const doc = parse(connected(null, "/home/we ird/$HOME/`x`", "linux").text);
    const h = doc.hooks.Stop?.[0]?.hooks[0];
    expect(h?.command).toContain('"/home/we ird/\\$HOME/\\`x\\`/bin/lemon-host"');
    expect(h?.commandWindows).toContain('"/home/we ird/`$HOME/``x``/bin/lemon-host"');
    expect(isCodexHandler(h)).toBe(true);
  });

  it("creates the file when it is missing or empty, and a second run changes nothing", () => {
    const first = connected(null);
    expect(first.changed).toBe(true);
    expect(first.text.endsWith("\n")).toBe(true);
    const again = connected(first.text);
    expect(again.changed).toBe(false);
    expect(again.text).toBe(first.text);
    expect(connected("").changed).toBe(true);
    expect(connected("  \n").text).toBe(first.text);
    expect(connected("\uFEFF" + first.text).changed).toBe(false);
  });

  it("keeps other keys, other events and other handlers of the same event", () => {
    const user = {
      model: "x",
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "notify-send done" }] }],
        PostToolUse: [
          { matcher: "Bash", hooks: [{ type: "command", command: "audit.sh" }] },
          "not an object",
        ],
        PermissionRequest: [{ hooks: [{ type: "command", command: "ask.sh" }] }],
      },
    };
    const r = connected(JSON.stringify(user));
    const doc = parse(r.text);
    expect(doc.model).toBe("x");
    expect(doc.hooks.PermissionRequest).toEqual(user.hooks.PermissionRequest);
    expect(doc.hooks.Stop?.[0]).toEqual(user.hooks.Stop[0]);
    expect(doc.hooks.Stop).toHaveLength(2);
    expect(doc.hooks.PostToolUse?.slice(0, 2)).toEqual(user.hooks.PostToolUse);
    expect(doc.hooks.PostToolUse).toHaveLength(3);
    expect(connected(r.text).changed).toBe(false);
  });

  it("replaces an earlier LEMON handler in place, also next to a handler of the user", () => {
    const old = (root: string) => ({
      type: "command",
      command: `"${root}/bin/lemon-host" record --root "${root}" --source codex --phase post`,
      timeout: 3,
    });
    const text = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: "command", command: "first.sh" }] },
          { hooks: [old("/old/root")] },
          { hooks: [{ type: "command", command: "last.sh" }] },
        ],
        SessionStart: [{ hooks: [{ type: "command", command: "mine.sh" }, old("/old/root")] }],
      },
    });
    const doc = parse(connected(text).text);
    expect(doc.hooks.Stop?.map((g) => g.hooks[0]?.command)).toEqual([
      "first.sh",
      handler("post").command,
      "last.sh",
    ]);
    expect(doc.hooks.Stop?.[1]?.hooks[0]).toEqual(handler("post", { async: true }));
    // A group that holds a user handler and a LEMON one keeps the user's, and LEMON's follows.
    expect(doc.hooks.SessionStart?.map((g) => g.hooks.map((h) => h.command))).toEqual([
      ["mine.sh"],
      [handler("post").command],
    ]);
    // Never two LEMON handlers in one event.
    const twice = connected(
      JSON.stringify({ hooks: { Stop: [{ hooks: [old("/a")] }, { hooks: [old("/b")] }] } }),
    );
    expect(parse(twice.text).hooks.Stop).toHaveLength(1);
  });

  it("recognizes a handler by its command line only", () => {
    expect(isCodexHandler(handler("post"))).toBe(true);
    expect(isCodexHandler({ commandWindows: handler("post").commandWindows })).toBe(true);
    expect(isCodexHandler({ command: "record --root /x --source claude-code" })).toBe(false);
    expect(isCodexHandler({ command: "record --root /x --source cursor" })).toBe(false);
    expect(isCodexHandler({ command: "echo hi" })).toBe(false);
    expect(isCodexHandler("record --root --source codex")).toBe(false);
    expect(isCodexHandler(null)).toBe(false);
  });

  it("refuses invalid JSON and wrong shapes and writes nothing", () => {
    for (const bad of [
      "{ not json",
      "[1]",
      '"text"',
      "null",
      '{"hooks":[]}',
      '{"hooks":{"Stop":{}}}',
    ]) {
      const c = connectCodex(bad, ROOT, "linux");
      expect(c.ok, bad).toBe(false);
      const d = disconnectCodex(bad);
      expect(d.ok, bad).toBe(false);
      if (!c.ok) expect(c.reason.length).toBeGreaterThan(0);
    }
  });
});

describe("Disconnect Codex", () => {
  it("removes exactly the LEMON handlers and what they leave empty", () => {
    const user = {
      model: "x",
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "notify-send done" }] }],
        PermissionRequest: [{ hooks: [{ type: "command", command: "ask.sh" }] }],
      },
    };
    const merged = connected(JSON.stringify(user)).text;
    const gone = disconnectCodex(merged);
    expect(gone.ok && gone.changed).toBe(true);
    if (gone.ok) expect(JSON.parse(gone.text)).toEqual(user);
  });

  it("removes a LEMON handler out of a group it shares and keeps the group", () => {
    const text = JSON.stringify({
      hooks: { Stop: [{ matcher: "x", hooks: [{ command: "a.sh" }, handler("post")] }] },
    });
    const gone = disconnectCodex(text);
    if (!gone.ok) throw new Error(gone.reason);
    expect(JSON.parse(gone.text)).toEqual({
      hooks: { Stop: [{ matcher: "x", hooks: [{ command: "a.sh" }] }] },
    });
  });

  it("drops the hooks key it emptied but keeps an empty one the person wrote", () => {
    const gone = disconnectCodex(connected().text);
    if (!gone.ok) throw new Error(gone.reason);
    expect(JSON.parse(gone.text)).toEqual({});
    const own = disconnectCodex('{"hooks":{}}');
    expect(own.ok && own.changed).toBe(false);
    expect(own.ok && own.text).toBe('{"hooks":{}}');
  });

  it("changes nothing in a file without LEMON handlers, and in a missing one", () => {
    const text = '{\n  "hooks": { "Stop": [ { "hooks": [ { "command": "a" } ] } ] }\n}\n';
    const r = disconnectCodex(text);
    expect(r.ok && r.changed).toBe(false);
    expect(r.ok && r.text).toBe(text);
    const none = disconnectCodex(null);
    expect(none.ok && none.changed).toBe(false);
  });

  it("is a second no-op after a first run", () => {
    const once = disconnectCodex(connected().text);
    if (!once.ok) throw new Error(once.reason);
    const twice = disconnectCodex(once.text);
    expect(twice.ok && twice.changed).toBe(false);
  });
});

describe("codexStatus", () => {
  it("tells connected, none and invalid", () => {
    expect(codexStatus(null)).toBe("none");
    expect(codexStatus("{}")).toBe("none");
    expect(codexStatus('{"hooks":{"Stop":[{"hooks":[{"command":"a"}]}]}}')).toBe("none");
    expect(codexStatus(connected().text)).toBe("connected");
    expect(codexStatus("{ nope")).toBe("invalid");
    expect(codexStatus('{"hooks":{"Stop":{"hooks":[]}}}')).toBe("none");
  });
});
