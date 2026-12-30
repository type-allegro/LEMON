// The entries of Codex, and whether the person trusted the hooks (docs/desktop.md sections 4.1 and
// 4.5).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  codexHooksSpec,
  codexServerSpec,
  earlierHooks,
  hookTrust,
  trustHash,
  trustOf,
  waitsUntilAnswered,
} from "./codex.ts";
import { hostOf } from "./command.ts";
import { SpliceError } from "./jsonc.ts";
import { Sandbox } from "./sandbox.test.ts";
import { TOML_NOTE, parseToml } from "./toml.ts";

const ROOT = "/home/u/.local/share/lemonade";

const spec = (root = ROOT, platform: NodeJS.Platform = "linux") =>
  codexHooksSpec("/x/hooks.json", hostOf(root, platform));
const connected = (text: string | null = null, root = ROOT, platform: NodeJS.Platform = "linux") =>
  spec(root, platform).connect(text, null).text;
const disconnected = (text: string) => spec().undo(text, null);

type Handler = Record<string, unknown>;
type Group = { matcher?: string; hooks: Handler[] };
const parse = (text: string) =>
  JSON.parse(text) as { hooks: Record<string, Group[]> } & Record<string, unknown>;

const LINE = `"${ROOT}/bin/lemonade-host" hook codex`;
const handler = (timeout: number, extra: Handler = {}): Handler => ({
  type: "command",
  command: LINE,
  timeout,
  ...extra,
});
const waiting = { statusMessage: "Waiting for your answer in the LEMON window" };

describe("Codex handlers", () => {
  it("writes the four hooks of section 4.5, without a matcher and none asynchronous", () => {
    expect(JSON.parse(connected())).toEqual({
      hooks: {
        UserPromptSubmit: [{ hooks: [handler(10)] }],
        PermissionRequest: [{ hooks: [handler(600, waiting)] }],
        SessionStart: [{ hooks: [handler(10)] }],
        // Codex allows this one 3 s at most.
        SessionEnd: [{ hooks: [handler(3)] }],
      },
    });
  });

  it("gives the hook of a request a day while Until I answer is chosen, and no other one", () => {
    const usual = parse(connected());
    const long = parse(
      codexHooksSpec("/x/hooks.json", hostOf(ROOT, "linux"), true).connect(null, null).text,
    );
    expect(long.hooks.PermissionRequest).toEqual([{ hooks: [handler(86_400, waiting)] }]);
    expect({ ...long.hooks, PermissionRequest: null }).toEqual({
      ...usual.hooks,
      PermissionRequest: null,
    });
  });

  it("reads from the settings of the host whether Until I answer is chosen", async () => {
    const sb = new Sandbox();
    const settings = join(sb.home, "settings.json");
    const of = (text: string) => (sb.write(settings, text), waitsUntilAnswered(sb.home));
    expect(await waitsUntilAnswered(sb.home), "no file").toBe(false);
    expect(await of('{ "v": 1, "codex": { "waitMs": 86400000 } }')).toBe(true);
    for (const text of [
      '{ "v": 1, "codex": { "waitMs": 540000 } }',
      '{ "v": 1, "risk": { "alwaysAsk": true } }',
      '{ "v": 1, "codex": 86400000 }',
      "not json",
      "null",
      "",
    ])
      expect(await of(text), text).toBe(false);
  });

  it("uses forward slashes, the .exe and a PowerShell line on Windows, spaces untouched", () => {
    const root = "C:\\Users\\Ann Lee\\AppData\\Local\\lemonade\\";
    const h = parse(connected(null, root, "win32")).hooks.UserPromptSubmit?.[0]?.hooks[0];
    const bin = "C:/Users/Ann Lee/AppData/Local/lemonade/bin/lemonade-host.exe";
    expect(h?.command).toBe(`"${bin}" hook codex`);
    expect(h?.commandWindows).toBe(`& "${bin}" hook codex`);
  });

  it("creates the file when it is missing or empty, and a second run changes nothing", () => {
    const first = connected();
    expect(first.endsWith("\n")).toBe(true);
    expect(connected(first)).toBe(first);
    for (const empty of ["", "  \n"]) expect(connected(empty)).toBe(first);
    expect(connected("\uFEFF" + first)).toBe("\uFEFF" + first);
  });

  it("keeps other keys, other events and other handlers of the same event, and stands last", () => {
    const user = {
      model: "x",
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "notify-send done" }] }],
        PermissionRequest: [
          { matcher: "Bash", hooks: [{ type: "command", command: "ask.sh" }] },
          "not an object",
        ],
      },
    };
    const text = connected(JSON.stringify(user));
    const doc = parse(text);
    expect(doc.model).toBe("x");
    expect(doc.hooks.Stop).toEqual(user.hooks.Stop);
    expect(doc.hooks.PermissionRequest).toEqual([
      ...user.hooks.PermissionRequest,
      { hooks: [handler(600, waiting)] },
    ]);
    expect(connected(text)).toBe(text);
  });

  it("replaces an earlier LEMON handler in place, also next to a handler of the person", () => {
    const old = (root: string) => ({
      type: "command",
      command: `"${root}/bin/lemonade-host" hook codex --root "${root}"`,
      timeout: 30,
    });
    const text = JSON.stringify({
      hooks: {
        SessionEnd: [
          { hooks: [{ type: "command", command: "first.sh" }] },
          { hooks: [old("/old/root")] },
          { hooks: [{ type: "command", command: "last.sh" }] },
        ],
        SessionStart: [{ hooks: [{ type: "command", command: "mine.sh" }, old("/old/root")] }],
      },
    });
    const doc = parse(connected(text));
    // Nobody else's hook changes its place, by which Codex knows what the person trusted.
    expect(doc.hooks.SessionEnd?.map((g) => g.hooks[0]?.command)).toEqual([
      "first.sh",
      LINE,
      "last.sh",
    ]);
    expect(doc.hooks.SessionEnd?.[1]?.hooks).toEqual([handler(3)]);
    expect(doc.hooks.SessionStart).toEqual([
      { hooks: [{ type: "command", command: "mine.sh" }, handler(10)] },
    ]);
    // Never two LEMON handlers in one event.
    const twice = connected(
      JSON.stringify({ hooks: { SessionEnd: [{ hooks: [old("/a")] }, { hooks: [old("/b")] }] } }),
    );
    expect(parse(twice).hooks.SessionEnd).toHaveLength(1);
  });

  it("refuses invalid JSON and wrong shapes, and comments, which Codex does not read", () => {
    for (const bad of [
      "{ not json",
      "[1]",
      '"text"',
      "null",
      '{"hooks":[]}',
      '{"hooks":{"SessionEnd":{}}}',
      '{ // why\n "hooks": {} }',
    ]) {
      expect(() => connected(bad), bad).toThrow(SpliceError);
      expect(() => disconnected(bad), bad).toThrow(SpliceError);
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
    expect(JSON.parse(disconnected(connected(JSON.stringify(user))))).toEqual(user);
  });

  it("removes a LEMON handler out of a group it shares and keeps the group", () => {
    const text = JSON.stringify({
      hooks: { Stop: [{ matcher: "x", hooks: [{ command: "a.sh" }, handler(3)] }] },
    });
    expect(JSON.parse(disconnected(text))).toEqual({
      hooks: { Stop: [{ matcher: "x", hooks: [{ command: "a.sh" }] }] },
    });
  });

  it("drops the hooks key it emptied but keeps an empty one the person wrote", () => {
    expect(JSON.parse(disconnected(connected()))).toEqual({});
    expect(disconnected('{"hooks":{}}')).toBe('{"hooks":{}}');
  });

  it("changes nothing in a file without LEMON handlers", () => {
    const text = '{\n  "hooks": { "Stop": [ { "hooks": [ { "command": "a" } ] } ] }\n}\n';
    expect(disconnected(text)).toBe(text);
    const once = disconnected(connected());
    expect(disconnected(once)).toBe(once);
  });
});

describe("Codex registration (section 4.1)", () => {
  it("adds [mcp_servers.lemonade] after one blank line and the LEMON note", async () => {
    const sb = new Sandbox();
    try {
      const config = sb.write(join(sb.codexHome, "config.toml"), 'model = "x"\n');
      await sb.connect("codex");
      expect(sb.read(config)).toBe(
        `model = "x"\n\n${TOML_NOTE}\n[mcp_servers.lemonade]\ncommand = ${JSON.stringify(sb.bin)}\nargs = ["mcp"]\nstartup_timeout_sec = 10\ntool_timeout_sec = 86400\ndefault_tools_approval_mode = "approve"\n`,
      );
      expect(parseToml(sb.read(config))).not.toBeNull();
    } finally {
      sb.dispose();
    }
  });

  it("rewrites a table that holds an old path, and Disconnect leaves no table of LEMON", async () => {
    const sb = new Sandbox();
    try {
      const old =
        '[mcp_servers.lemonade]\ncommand = "/old/lemonade-host"\nargs = ["mcp", "--root", "/old"]\n';
      const config = sb.write(join(sb.codexHome, "config.toml"), old + "\n[other]\nx = 1\n");
      await sb.connect("codex");
      const now = sb.read(config);
      expect(now).toContain("tool_timeout_sec = 86400");
      expect(now).not.toContain("/old");
      expect(now.endsWith("\n[other]\nx = 1\n")).toBe(true);
      await sb.disconnect("codex");
      // The old table was LEMON's too, of a root it no longer has.
      expect(sb.read(config)).toBe("\n[other]\nx = 1\n");
    } finally {
      sb.dispose();
    }
  });

  it("removes what Codex keeps below the table, and nothing beside it", () => {
    const server = codexServerSpec("/x/config.toml", hostOf(ROOT, "linux"));
    const text = 'a = 1\n\n[mcp_servers.other]\ncommand = "o"\n';
    const more =
      '\n[mcp_servers.lemonade.tools.report_step]\napproval_mode = "approve"\n\n[mcp_servers.other.tools.x]\ny = 1\n';
    const now = server.connect(text, null).text + more;
    expect(parseToml(now)).not.toBeNull();
    expect(server.undo(now, null)).toBe(text + "\n[mcp_servers.other.tools.x]\ny = 1\n");
    // A server of the person with this name stays, with what is below it.
    const theirs =
      '[mcp_servers.lemonade]\ncommand = "npx"\n\n[mcp_servers.lemonade.env]\nA = "1"\n';
    expect(server.undo(theirs, null)).toBe(theirs);
  });
});

describe("the trust of the hooks (section 4.5)", () => {
  const sample = JSON.parse(
    readFileSync(join(process.cwd(), "tests", "connect", "fixtures", "codex-trust.json"), "utf8"),
  ) as { hooks: { hooks: Record<string, Group[]> }; state: Record<string, string> };
  const FILE = "/home/u/.codex/hooks.json";
  const HOOKS = JSON.stringify(sample.hooks, null, 2);
  const table = (place: string, hash: string, more = "", file = FILE) =>
    `[hooks.state.${JSON.stringify(`${file}:${place}`)}]\ntrusted_hash = "${hash}"\n${more}`;
  const config = (change: (place: string, hash: string) => string = table) =>
    Object.entries(sample.state)
      .map(([place, hash]) => change(place, hash))
      .join("\n");
  const trust = (over: Partial<Parameters<typeof hookTrust>[0]> = {}) =>
    hookTrust({ files: [FILE], hooks: HOOKS, config: config(), windows: false, ...over });
  const all = (state: string) => ({
    UserPromptSubmit: state,
    PermissionRequest: state,
    SessionStart: state,
    SessionEnd: state,
  });

  it("forms every hash of a file that Codex 0.180.0 wrote", () => {
    for (const [event, groups] of Object.entries(sample.hooks.hooks))
      groups.forEach((group, g) =>
        group.hooks.forEach((h, i) => {
          const name = event.replace(/(?!^)[A-Z]/g, "_$&").toLowerCase();
          expect(trustHash(event, group.matcher, h, String(h.command))).toBe(
            sample.state[`${name}:${g}:${i}`],
          );
        }),
      );
  });

  it("is ok for each hook whose hash stands at its place", () => {
    expect(trust()).toEqual(all("ok"));
    expect(trustOf(trust())).toBe("ok");
  });

  it("is needed without a record, with another hash and at another place", () => {
    expect(trust({ config: null })).toEqual(all("needed"));
    expect(trust({ config: "" })).toEqual(all("needed"));
    const moved = table("session_end:1:0", sample.state["session_end:0:0"] ?? "");
    expect(trust({ config: moved })).toEqual(all("needed"));
    const changed = HOOKS.replace('"timeout": 3', '"timeout": 4');
    expect(trust({ hooks: changed })).toEqual({ ...all("ok"), SessionEnd: "needed" });
    expect(trustOf(trust({ hooks: changed }))).toBe("needed");
    expect(trust({ files: ["/other/hooks.json"] })).toEqual(all("needed"));
  });

  it("tells a hook that the person switched off", () => {
    const off = config((place, hash) =>
      table(place, hash, place.startsWith("session_end") ? "enabled = false\n" : ""),
    );
    expect(trust({ config: off })).toEqual({ ...all("ok"), SessionEnd: "off" });
    expect(trustOf(trust({ config: off }))).toBe("needed");
  });

  it("reads the state as inline tables too", () => {
    const entries = Object.entries(sample.state).map(
      ([place, hash]) => `${JSON.stringify(`${FILE}:${place}`)} = { trusted_hash = "${hash}" }`,
    );
    expect(trust({ config: `[hooks.state]\n${entries.join("\n")}\n` })).toEqual(all("ok"));
    expect(trust({ config: `[hooks]\nstate = { ${entries.join(", ")} }\n` })).toEqual(all("ok"));
  });

  it("is unknown when one of the files cannot be read", () => {
    expect(trust({ config: "a = = 1" })).toBeNull();
    expect(trust({ hooks: "{" })).toBeNull();
    expect(trustOf(null)).toBe("unknown");
  });

  it("knows the place of a file in every spelling of Windows, and only there", () => {
    const file = "C:\\Users\\Ann\\.codex\\hooks.json";
    for (const spelling of [
      "c:\\users\\ann\\.codex\\hooks.json",
      "\\\\?\\C:\\Users\\Ann\\.codex\\hooks.json",
      "C:/Users/Ann/.codex/hooks.json",
    ]) {
      const other = config((place, hash) => table(place, hash, "", spelling));
      expect(trust({ files: [file], config: other, windows: true }), spelling).toEqual(all("ok"));
      expect(trust({ files: [file], config: other })).toEqual(all("needed"));
    }
  });

  it("counts the status line and, on Windows, the PowerShell line in the hash", () => {
    const hooks = connected(null, "C:\\r", "win32");
    const doc = parse(hooks);
    const own = doc.hooks.PermissionRequest?.[0]?.hooks[0] as Handler;
    expect(own.statusMessage).toBe(waiting.statusMessage);
    const file = "C:\\h\\hooks.json";
    const stored = (hash: string) =>
      hookTrust({
        files: [file],
        hooks,
        config: table("permission_request:0:0", hash, "", file),
        windows: true,
      })?.PermissionRequest;
    const hash = (h: Handler, line: unknown) =>
      trustHash("PermissionRequest", undefined, h, String(line));
    expect(stored(hash(own, own.commandWindows))).toBe("ok");
    const { statusMessage: _, ...silent } = own;
    expect(stored(hash(silent, own.commandWindows))).toBe("needed");
  });

  it("goes with Disconnect, and that of every other hook stays", () => {
    const host = hostOf("C:/Users/Ann/AppData/Local/lemonade", "win32");
    // As Codex 0.174.0 writes it on Windows: the places in single quotes, one blank line between.
    const key = (place: string) => `[hooks.state.'C:\\Users\\Ann\\.codex\\hooks.json:${place}']`;
    const noted = (place: string, hash: string, more = "") =>
      `\n${key(place)}\ntrusted_hash = "${hash}"\n${more}`;
    const { hooks } = parse(connected(null, "C:/Users/Ann/AppData/Local/lemonade", "win32"));
    const ours = Object.entries(hooks).map(([event, [group]], i) => {
      const own = group?.hooks[0] as Handler;
      const name = event.replace(/(?!^)[A-Z]/g, "_$&").toLowerCase();
      const hash = trustHash(event, undefined, own, String(own.commandWindows));
      return noted(`${name}:${i}:0`, hash, i === 1 ? "enabled = false\n" : "");
    });
    expect(ours).toHaveLength(4);
    const earlier = { ...handler(9), commandWindows: "& 'C:/old/lemonade-host.exe' hook codex" };
    const old = noted("stop:0:0", trustHash("Stop", undefined, earlier, earlier.commandWindows));
    const others = [
      noted("stop:1:0", "sha256:00"),
      '\n[projects."c:/x"]\ntrust_level = "trusted"\n',
    ];
    const before = 'model = "x"\n';

    const server = codexServerSpec("/x/config.toml", host);
    const mixed = [ours[0], others[0], ours[1], old, ours[2], ours[3], others[1]].join("");
    const text = server.connect(before, null).text + mixed;
    expect(parseToml(text)).not.toBeNull();
    expect(server.undo(text, null)).toBe(before + others[0] + old + others[1]);
    // The record of `hooks.json` knows what an earlier version wrote.
    const record = {
      ...{ path: "/x/hooks.json", existed: false, before: "", beforeSha256: "", afterSha256: "" },
      members: [{ at: "/hooks/Stop" }, { at: "/hooks/Stop", element: { hooks: [earlier] } }],
    };
    const cleaned = (earlier: string[]) =>
      codexServerSpec("/x/config.toml", host, earlier).undo(text, null);
    expect(cleaned(earlierHooks("", record))).toBe(before + others.join(""));
    // Without a record it is the file itself that has them, beside hooks of others.
    const both = [{ command: "a" }, earlier];
    const there = JSON.stringify({ hooks: { Stop: [{ hooks: both }], Other: null } });
    expect(cleaned(earlierHooks(there, null))).toBe(before + others.join(""));
    expect(earlierHooks('{"hooks":{"Stop":[{"hooks":[{"command":"a"}]}]}}', null)).toEqual([]);
    expect(earlierHooks("{", null)).toEqual([]);
  });

  it("says nothing of a file without a hook of LEMON", () => {
    expect(trust({ hooks: '{"hooks":{"Stop":[{"hooks":[{"command":"a"}]}]}}' })).toEqual({});
  });
});
