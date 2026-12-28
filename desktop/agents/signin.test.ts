// How the sign-in of an agent opens in a terminal window (docs/desktop.md section 4.7). No window
// opens here: the commands are compared, and run without one.
import "../../tests/connect/guard.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { agentScript, standIn } from "../../tests/connect/standin.ts";
import {
  INSTALL_PAGES,
  SIGN_IN_ARGS,
  TERMINALS,
  beforeOf,
  launch,
  linuxSignIn,
  macSignIn,
  windowsSignIn,
  type SignIn,
} from "./signin.ts";

const base = mkdtempSync(join(tmpdir(), "lemon-sign-in-"));
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

const signIn = (over: Partial<SignIn> = {}): SignIn => ({
  program: "/opt/my tools/claude",
  args: SIGN_IN_ARGS["claude-code"],
  env: { HOME: "/home/u" },
  extra: { PATH: "/a:/b", CLAUDE_CONFIG_DIR: "/c d" },
  closing: "Press Enter.",
  ...over,
});

describe("Linux", () => {
  it("hands each terminal the command as words, after what it needs in front", () => {
    const start = linuxSignIn("/usr/bin/konsole", beforeOf("konsole"), signIn());
    expect(start.program).toBe("/usr/bin/konsole");
    expect(start.args.slice(0, 6)).toEqual([
      "-e",
      "/usr/bin/env",
      "PATH=/a:/b",
      "CLAUDE_CONFIG_DIR=/c d",
      "/bin/sh",
      "-c",
    ]);
    expect(start.args.slice(7)).toEqual(["Press Enter.", "/opt/my tools/claude", "auth", "login"]);
  });

  it("knows the words of the person's own terminal, and takes -e for one it does not know", () => {
    expect(beforeOf("/usr/bin/kitty")).toEqual([]);
    expect(beforeOf("gnome-terminal")).toEqual(["--"]);
    expect(beforeOf("st")).toEqual(["-e"]);
    expect(TERMINALS[0]?.name).toBe("xdg-terminal-exec");
    expect(TERMINALS.at(-1)?.name).toBe("xterm");
  });

  it("closes after a sign-in, and waits when it failed", ({ skip }) => {
    skip(process.platform === "win32", "Windows opens cmd.exe instead, as below");
    const run = (code: number) => {
      const folder = join(base, `sh ${code}`);
      const program = standIn(folder, "claude", agentScript("claude", { "auth login": { code } }));
      const extra = { PATH: process.env.PATH ?? "" };
      const { args } = linuxSignIn("x", [], signIn({ program, extra }));
      const [first = "", ...rest] = args;
      return execFileSync(first, rest, { input: "\n", encoding: "utf8" });
    };
    expect(run(0)).toBe("");
    expect(run(1)).toBe("\nPress Enter.\n");
  });
});

describe("macOS", () => {
  it("gives Terminal one line in quotes that keep every character", () => {
    const { program, args } = macSignIn(signIn({ program: `/a "b"/it's\\claude` }));
    expect(program).toBe("/usr/bin/osascript");
    expect(args[1]).toBe(
      `tell application "Terminal" to do script "/usr/bin/env 'PATH=/a:/b' 'CLAUDE_CONFIG_DIR=/c d' '/a \\"b\\"/it'\\\\''s\\\\claude' auth login"`,
    );
    expect(args[3]).toBe('tell application "Terminal" to activate');
  });
});

describe("Windows", () => {
  it("opens a window by start, with the path in a variable", () => {
    const program = "C:\\a & b\\codex.exe";
    const start = windowsSignIn(signIn({ program, args: ["login"], env: { Path: "x" } }));
    expect(start.args).toEqual([
      "/d",
      "/s",
      "/c",
      '"start "LEMON" cmd.exe /v:on /d /s /c ""!LEMONADE_PROGRAM!" login || pause""',
    ]);
    expect(start.env).toEqual({
      PATH: "/a:/b",
      CLAUDE_CONFIG_DIR: "/c d",
      LEMONADE_PROGRAM: program,
    });
    expect(start.verbatim).toBe(true);
    const script = windowsSignIn(signIn({ program: "C:\\a\\codex.cmd" }));
    expect(script.args[3]).toContain('"call "!LEMONADE_PROGRAM!" auth login || pause"');
  });

  it.runIf(process.platform === "win32")(
    "runs the agent through both shells, in a folder with odd letters",
    async () => {
      const folder = join(base, "한글 & (x)");
      const program = standIn(folder, "claude", agentScript("claude", { "auth login": {} }));
      const env = process.env;
      const extra = { PATH: env.PATH ?? "", CLAUDE_CONFIG_DIR: "C:\\c d" };
      // `/b` keeps the command in the hidden window of the first shell.
      const start = windowsSignIn(signIn({ program, env, extra }), undefined, "/b ");
      expect(await launch(start, "win32")).toBe(true);
      const log = join(folder, "claude.log");
      const read = () => {
        try {
          return readFileSync(log, "utf8");
        } catch {
          return "";
        }
      };
      await expect.poll(read, { timeout: 8000 }).toBe('["auth login","C:\\\\c d"]\n');
    },
  );

  it.runIf(process.platform === "win32")("closes after a sign-in, and waits when it failed", () => {
    const run = (code: number) => {
      const folder = join(base, `cmd ${code}`);
      const program = standIn(folder, "claude", agentScript("claude", { "auth login": { code } }));
      const { args, env } = windowsSignIn(
        signIn({ program, extra: { PATH: process.env.PATH ?? "" } }),
      );
      // The second shell, which has the window and its keys: `start "LEMON" cmd.exe …`.
      const line = args[3]!.slice('"start "LEMON" cmd.exe '.length, -1);
      const rest = { env, input: "\r\n", encoding: "utf8", windowsHide: true } as const;
      const done = spawnSync("cmd.exe", [line], { ...rest, windowsVerbatimArguments: true });
      expect(done.status).toBe(0);
      return done.stdout;
    };
    expect(run(0)).toBe("");
    // `pause` says in the language of Windows that a key goes on.
    expect(run(1).trim()).not.toBe("");
  });
});

describe("a start", () => {
  it("that is not possible is said and does not throw", async () => {
    const gone = { program: join(base, "gone"), args: [], env: process.env };
    expect(await launch(gone, process.platform)).toBe(false);
  });

  it("has a page to install each agent, over https", () => {
    for (const page of Object.values(INSTALL_PAGES)) expect(new URL(page).protocol).toBe("https:");
  });
});
