// What Connect writes as a command, and what it takes for its own (docs/desktop.md 2.3, 4.1).
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  hookArgs,
  hookLine,
  hostOf,
  isHookLine,
  isHostProgram,
  isOurHook,
  isOurServer,
  mcpArgs,
} from "./command.ts";

const ROOT = "/home/u/.local/share/lemonade";
const WINDOWS = "C:\\Users\\Ann Lee\\AppData\\Local\\lemonade\\";

describe("the command", () => {
  it("names the program in <root>/bin with forward slashes, and .exe on Windows", () => {
    expect(hostOf(ROOT, "linux")).toEqual({
      program: `${ROOT}/bin/lemonade-host`,
      root: [],
      platform: "linux",
    });
    expect(hostOf(WINDOWS, "win32").program).toBe(
      "C:/Users/Ann Lee/AppData/Local/lemonade/bin/lemonade-host.exe",
    );
    expect(hookArgs(hostOf(ROOT, "linux"), "claude-code")).toEqual(["hook", "claude-code"]);
    expect(mcpArgs(hostOf(ROOT, "linux"))).toEqual(["mcp"]);
  });

  it("is one line for Codex and Cursor, in the quoting of its shell", () => {
    const host = hostOf(WINDOWS, "win32");
    expect(hookLine(host, "codex", "sh")).toBe(
      '"C:/Users/Ann Lee/AppData/Local/lemonade/bin/lemonade-host.exe" hook codex',
    );
    expect(hookLine(host, "cursor", "powershell")).toBe(
      '& "C:/Users/Ann Lee/AppData/Local/lemonade/bin/lemonade-host.exe" hook cursor',
    );
    const odd = hostOf("/home/we ird/$HOME/`x`", "linux");
    expect(hookLine(odd, "codex", "sh")).toBe(
      '"/home/we ird/\\$HOME/\\`x\\`/bin/lemonade-host" hook codex',
    );
    expect(hookLine(odd, "codex", "powershell")).toBe(
      '& "/home/we ird/`$HOME/``x``/bin/lemonade-host" hook codex',
    );
  });

  it("names the data folder only when it is not the one above bin", () => {
    const root = join(process.cwd(), "data folder");
    const name = process.platform === "win32" ? "lemonade-host.exe" : "lemonade-host";
    expect(hostOf(root, process.platform, join(root, "bin", name)).root).toEqual([]);
    const away = hostOf(root, process.platform, join(process.cwd(), "target", "debug", name));
    const forward = root.replace(/\\/g, "/");
    expect(mcpArgs(away)).toEqual(["mcp", "--root", forward]);
    expect(hookArgs(away, "claude-code")).toEqual(["hook", "claude-code", "--root", forward]);
    expect(hookLine(away, "codex", "sh")).toMatch(/ hook codex --root ".*data folder"$/);
    expect(isHookLine(hookLine(away, "codex", "sh"))).toBe(true);
  });

  it("never has the words by which the published extension takes a command for its own", () => {
    const away = hostOf(ROOT, "linux", "/opt/lemonade-host");
    for (const line of [
      hookLine(hostOf(ROOT, "linux"), "codex", "sh"),
      hookLine(away, "cursor", "powershell"),
      hookArgs(away, "claude-code").join(" "),
    ])
      expect(line).not.toMatch(/record --root|--source|\brecord\b/);
  });
});

describe("recognition", () => {
  it.each([
    '"/x y/bin/lemonade-host" hook codex',
    "'/x y/bin/lemonade-host' hook codex",
    "/x/bin/lemonade-host hook codex",
    "/x\\ y/bin/lemonade-host hook codex",
    '"/x y"/bin/lemonade-host hook codex',
    '"$HOME/bin/lemonade-host" hook codex',
    '"/x/\\$y/lemonade-host" "hook" codex',
    "lemonade-host hook",
    "  lemonade-host.exe   hook cursor  ",
    '& "C:/x y/bin/lemonade-host.exe" hook cursor',
    "& 'C:\\x y\\bin\\lemonade-host.exe' hook cursor",
    "C:\\x\\bin\\lemonade-host.exe hook cursor",
    '"C:\\x y\\bin\\lemonade-host.exe" hook cursor',
    '&"C:/`$x/lemonade-host.exe" hook cursor',
    '"/x/lemonade-host" hook codex 2>/dev/null',
    '"/x/lemonade-host" hook; true',
  ])("takes %s for ours", (line) => {
    expect(isHookLine(line)).toBe(true);
    expect(isOurHook({ type: "command", command: line })).toBe(true);
    expect(isOurHook({ commandWindows: line })).toBe(true);
  });

  it.each([
    '"/x/bin/lemon-host" hook codex',
    '"/x/bin/lemon-host" record --root "/x" --source codex --phase post',
    '"/x/bin/lemonade-host" record --root "/x" --source codex --phase post',
    '"/x/bin/lemonade-host" mcp',
    '"/x/bin/lemonade-host" hooks',
    '"/x/bin/lemonade-host"',
    '"/x/bin/lemonade-host hook codex"',
    "/x/bin/my-lemonade-host hook codex",
    "/x/lemonade-host/run hook codex",
    "echo lemonade-host hook",
    "env A=1 lemonade-host hook",
    "lemonade-host;hook",
    "",
  ])("does not take %s for ours", (line) => {
    expect(isHookLine(line)).toBe(false);
    expect(isOurHook({ command: line })).toBe(false);
  });

  it("reads the exec form by its program and its first argument", () => {
    const command = "C:/x/bin/lemonade-host.exe";
    expect(isOurHook({ command, args: ["hook", "claude-code"] })).toBe(true);
    expect(isOurHook({ command, args: ["record", "hook"] })).toBe(false);
    expect(isOurHook({ command: "/x/lemon-host", args: ["hook", "claude-code"] })).toBe(false);
    expect(isOurHook({ command, args: [] })).toBe(false);
    for (const other of [42, null, "lemonade-host hook", ["lemonade-host", "hook"], {}])
      expect(isOurHook(other)).toBe(false);
    expect(isHookLine(42)).toBe(false);
  });

  it("leaves a handler alone whose own line is another program", () => {
    const commandWindows = '& "C:/x/lemonade-host.exe" hook codex';
    expect(isOurHook({ command: "./mine.sh", commandWindows })).toBe(false);
  });

  it("knows a server of ours", () => {
    expect(isOurServer({ command: "/x/lemonade-host", args: ["mcp"] })).toBe(true);
    expect(isOurServer({ command: "/x/lemonade-host", args: ["mcp", "--root", "/y"] })).toBe(true);
    expect(isOurServer({ command: "/x/lemon-host", args: ["mcp"] })).toBe(false);
    expect(isOurServer({ command: "/x/lemonade-host", args: ["serve", "mcp"] })).toBe(false);
    expect(isOurServer({ command: "npx", args: ["mcp"] })).toBe(false);
    expect(isOurServer("lemonade-host mcp")).toBe(false);
    expect(isHostProgram(undefined)).toBe(false);
  });
});
