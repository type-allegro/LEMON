// What the commands and the webviews do (docs/extension.md section 6): the ID reader of the
// commands that act on an item (section 6.12), and what the start screen says of the agents'
// commands on this computer (sections 6.6 and 7.6), played by stand-ins in temporary folders.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { Actions, agentCall, findAgent, idOf } from "./actions";

vi.mock("vscode", async (original) => ({
  ...(await original<object>()),
  workspace: { workspaceFolders: undefined },
}));

describe("idOf", () => {
  it("reads a numeric ID from a number or from the named keys of an object", () => {
    expect(idOf(7, ["episode"])).toBe(7);
    expect(idOf({ episodeId: 3 }, ["episode", "episodeId"])).toBe(3);
    expect(idOf({ episode: "3" }, ["episode"])).toBeUndefined();
    expect(idOf(1.5, ["episode"])).toBeUndefined();
  });
});

let base = "";
const folder = (...parts: string[]) => {
  const path = join(base, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
};
const put = (dir: string, name: string, text = "") => {
  const path = join(dir, name);
  writeFileSync(path, text);
  chmodSync(path, 0o755);
  return path;
};

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "lemon-tools-"));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("where an agent's command is (section 7.6, the rule of host/src/session/process.rs)", () => {
  it("finds the .cmd that npm installs on Windows", async () => {
    const npm = folder("npm");
    const shim = put(npm, "claude.cmd");
    expect(await findAgent("claude", { path: npm, platform: "win32", outside: [] })).toBe(shim);
    // A file of the bare name is npm's script for a POSIX shell; Windows runs none.
    put(npm, "codex");
    expect(await findAgent("codex", { path: npm, platform: "win32", outside: [] })).toBeNull();
  });

  it("takes the first folder of PATH, and in one folder .exe before .cmd", async () => {
    const [first, second] = [folder("first"), folder("second")];
    const path = `${first};"${second}"`;
    const at = (name: string) => findAgent(name, { path, platform: "win32", outside: [] });
    const shim = put(first, "claude.cmd");
    put(second, "claude.exe");
    expect(await at("claude")).toBe(shim);
    const exe = put(first, "claude.exe");
    expect(await at("claude")).toBe(exe);
    // The quotes Windows allows around a folder are not of its name.
    expect(await at("codex")).toBeNull();
    const quoted = put(second, "codex.cmd");
    expect(await at("codex")).toBe(quoted);
  });

  it("runs nothing of the project: no relative folder, no folder of the workspace", async () => {
    const work = folder("work");
    const bin = folder("work", "node_modules", ".bin");
    const own = folder("bin");
    const before = process.cwd();
    // The drive that a path without a drive letter is on.
    process.chdir(tmpdir());
    try {
      for (const platform of ["linux", "win32"] as const) {
        const name = platform === "win32" ? "claude.cmd" : "claude";
        put(bin, name);
        put(own, name);
        const split = platform === "win32" ? ";" : ":";
        // A PATH that is split at ":" holds no drive letter: on Windows its folders are named from
        // the root of the drive.
        const named = (path: string) =>
          platform === "win32" ? path : path.slice(parse(path).root.length - 1);
        const at = (path: string[]) =>
          findAgent("claude", { path: path.join(split), platform, outside: [work] });
        expect(await at(["", ".", "node_modules/.bin", named(work), named(bin)])).toBeNull();
        expect(await at([named(bin), named(own)])).toBe(join(named(own), name));
      }
    } finally {
      process.chdir(before);
    }
  });

  it("takes no folder and no file that cannot run", async () => {
    const bin = folder("bin");
    folder("bin", "claude");
    const at = (name: string) => findAgent(name, { path: bin, platform: "linux", outside: [] });
    expect(await at("claude")).toBeNull();
    if (process.platform !== "win32") {
      chmodSync(put(bin, "codex"), 0o644);
      expect(await at("codex")).toBeNull();
    }
  });

  it("runs a .cmd through cmd.exe with its path in quotes, and everything else as it is", () => {
    const shim = "C:\\Users\\A B\\npm\\claude.cmd";
    expect(agentCall(shim, ["auth", "status", "--json"], "win32", "C:\\Windows")).toEqual({
      file: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", `""${shim}" auth status --json"`],
      verbatim: true,
    });
    const exe = "C:\\bin\\codex.exe";
    expect(agentCall(exe, ["login", "status"], "win32", "C:\\Windows")).toEqual({
      file: exe,
      args: ["login", "status"],
      verbatim: false,
    });
    // cmd.exe reads %NAME% inside quotes too: such a path is not run.
    expect(agentCall("C:\\%TEMP%\\claude.cmd", ["--version"], "win32", "C:\\Windows")).toBeNull();
    expect(agentCall("/usr/bin/claude", ["--version"], "linux", undefined)).toEqual({
      file: "/usr/bin/claude",
      args: ["--version"],
      verbatim: false,
    });
  });
});

describe(
  "what the start screen says of the agents' commands (sections 6.6 and 7.6)",
  { timeout: 30_000 },
  () => {
    const names = ["PATH", "HOME", "USERPROFILE", "CODEX_HOME", "LEMON_EXTERNAL_PROVIDERS"];
    const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    const refresh = vi.fn(async () => {});
    let bin = "";
    let calls = "";

    /** A command on PATH that plays `answers`: JavaScript by its arguments, joined with spaces. */
    const play = (name: string, answers: Record<string, string>) => {
      const script = put(
        folder("scripts"),
        `${name}.cjs`,
        `const args = process.argv.slice(2).join(" ");
require("node:fs").appendFileSync(${JSON.stringify(calls)}, ${JSON.stringify(name)} + " " + args + "\\n");
const answers = ${JSON.stringify(answers)};
if (!(args in answers)) process.exit(9);
new Function("process", answers[args])(process);`,
      );
      if (process.platform === "win32")
        put(bin, `${name}.cmd`, `@"${process.execPath}" "${script}" %*\r\n`);
      else put(bin, name, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    };
    const say = (text: string, exit = 0) =>
      `process.stdout.write(${JSON.stringify(text + "\n")}); process.exitCode = ${exit};`;
    const asked = () =>
      existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").sort() : [];
    const actions = (states: object[] = []) =>
      new Actions(
        {} as never,
        { stateList: () => states } as never,
        {} as never,
        {} as never,
        {} as never,
        { refresh } as never,
        {} as never,
      );
    /** The rows as [version, signedIn], in the order of the screen. */
    const rows = async (on: Actions, firstRun = true) =>
      (await on.startTools(firstRun)).map(({ version, signedIn }) => [version, signedIn]);
    const CLAUDE = { "--version": say("2.1.349 (Claude Code)") };
    const STATUS = "auth status --json";
    const CODEX = { "--version": say("codex-cli 0.177.4") };

    beforeEach(() => {
      bin = folder("bin");
      calls = join(base, "calls.txt");
      refresh.mockClear();
      const home = folder("home");
      Object.assign(process.env, {
        PATH: bin,
        HOME: home,
        USERPROFILE: home,
        CODEX_HOME: folder("home", ".codex"),
      });
      delete process.env.LEMON_EXTERNAL_PROVIDERS;
    });
    afterEach(() => {
      // Key by key: `homedir()` reads the environment of the process, not this object.
      for (const name of names) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
      }
    });

    it("answers at once with what is installed, and with version and login when they have come", async () => {
      play("claude", {
        ...CLAUDE,
        [STATUS]: say(
          JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "a@b.invalid" }),
        ),
      });
      play("codex", { ...CODEX, "login status": say("Logged in using ChatGPT") });
      const on = actions();
      // The first paint waits for no command: the rows have the tools' names.
      expect(await rows(on)).toEqual([
        ["claude", null],
        ["codex", null],
        [null, null],
      ]);
      await vi.waitFor(
        async () =>
          expect(await rows(on)).toEqual([
            ["claude 2.1.349", true],
            ["codex 0.177.4", true],
            [null, null],
          ]),
        { timeout: 10_000 },
      );
      // The window writes its state again for each answer, and each question went out once.
      expect(refresh).toHaveBeenCalled();
      await rows(on);
      expect(asked()).toEqual([
        "claude --version",
        `claude ${STATUS}`,
        "codex --version",
        "codex login status",
      ]);
      expect(JSON.stringify(await on.startTools(true))).not.toContain("a@b.invalid");
    });

    it("says a tool is not signed in, and says nothing where it cannot know", async () => {
      play("claude", { ...CLAUDE, [STATUS]: say(JSON.stringify({ loggedIn: false }), 1) });
      play("codex", { ...CODEX, "login status": say("", 1) });
      play("cursor-agent", { "--version": say("2026.11.02-a1b2c3") });
      const on = actions();
      await vi.waitFor(
        async () =>
          expect(await rows(on)).toEqual([
            ["claude 2.1.349", false],
            ["codex 0.177.4", false],
            ["cursor-agent 2026.11.02-a1b2c3", null],
          ]),
        { timeout: 10_000 },
      );
      expect(asked().filter((line) => line.startsWith("cursor-agent"))).toEqual([
        "cursor-agent --version",
      ]);
      // A version of a tool that does not know the question answers something else.
      play("claude", { ...CLAUDE, [STATUS]: say("error: unknown command", 1) });
      play("codex", { ...CODEX, "login status": say("unrecognized subcommand", 2) });
      const other = actions();
      await rows(other);
      await vi.waitFor(() => expect(asked()).toHaveLength(10), { timeout: 10_000 });
      await vi.waitFor(
        async () =>
          expect((await rows(other)).map(([version]) => version)).toEqual([
            "claude 2.1.349",
            "codex 0.177.4",
            "cursor-agent 2026.11.02-a1b2c3",
          ]),
        { timeout: 10_000 },
      );
      await new Promise((done) => setTimeout(done, 500));
      expect((await rows(other)).map(([, signedIn]) => signedIn)).toEqual([null, null, null]);
    });

    it("never calls a slow command not found: its version may come after 3 s", async () => {
      // cursor-agent takes 0.7 to 1 s to say its version on an idle laptop, longer on a busy one.
      const slow = (text: string) =>
        `setTimeout(() => process.stdout.write(${JSON.stringify(text + "\n")}), 3000);`;
      play("claude", { "--version": slow("2.1.349 (Claude Code)") });
      play("codex", { "--version": slow("codex-cli 0.177.4") });
      play("cursor-agent", { "--version": slow("2026.11.02-a1b2c3") });
      const on = actions();
      const versions = async () => (await rows(on, false)).map(([version]) => version);
      expect(await versions()).toEqual(["claude", "codex", "cursor-agent"]);
      await new Promise((done) => setTimeout(done, 2000));
      expect(await versions()).toEqual(["claude", "codex", "cursor-agent"]);
      await vi.waitFor(
        async () =>
          expect(await versions()).toEqual([
            "claude 2.1.349",
            "codex 0.177.4",
            "cursor-agent 2026.11.02-a1b2c3",
          ]),
        { timeout: 15_000 },
      );
      expect(asked()).toEqual(["claude --version", "codex --version", "cursor-agent --version"]);
    });

    it("does not keep an answer that ran into the time limit: it asks when the page shows again", async () => {
      play("claude", { ...CLAUDE, [STATUS]: "setTimeout(() => {}, 60000);" });
      const on = actions();
      on.toolLimit = 1500;
      await rows(on);
      await vi.waitFor(() => expect(asked()).toHaveLength(2), { timeout: 10_000 });
      await new Promise((done) => setTimeout(done, 2000));
      expect((await rows(on))[0]).toEqual(["claude 2.1.349", null]);
      // A command that hangs is not started again and again while the page stays.
      await rows(on);
      expect(asked()).toHaveLength(2);
      play("claude", { ...CLAUDE, [STATUS]: say(JSON.stringify({ loggedIn: true })) });
      on.toolsShown();
      await vi.waitFor(async () => expect((await rows(on))[0]).toEqual(["claude 2.1.349", true]), {
        timeout: 10_000,
      });
    });

    it("asks again after a while when a tool is missing or not signed in, as the person fixes it in a terminal", async () => {
      play("codex", { ...CODEX, "login status": say("", 1) });
      const on = actions();
      on.toolAgain = 300;
      await vi.waitFor(async () => expect((await rows(on))[1]).toEqual(["codex 0.177.4", false]), {
        timeout: 10_000,
      });
      play("codex", { ...CODEX, "login status": say("Logged in using ChatGPT") });
      play("claude", { ...CLAUDE, [STATUS]: say(JSON.stringify({ loggedIn: true })) });
      await vi.waitFor(
        async () =>
          expect(await rows(on)).toEqual([
            ["claude 2.1.349", true],
            ["codex 0.177.4", true],
            [null, null],
          ]),
        { timeout: 10_000 },
      );
    });

    it("runs no command of the checkout the window's folder is in", async () => {
      // PATH leads into the repository, as direnv makes it, and the window is on repo/web.
      const top = folder("repo");
      bin = folder("repo", "node_modules", ".bin");
      process.env.PATH = bin;
      play("claude", { ...CLAUDE, [STATUS]: say(JSON.stringify({ loggedIn: true })) });
      const web = { folder: { path: folder("repo", "web") }, checkout: { top, inside: "web" } };
      expect((await rows(actions([web])))[0]).toEqual([null, null]);
      expect(asked()).toEqual([]);
      const elsewhere = actions();
      expect((await rows(elsewhere))[0]).toEqual(["claude", null]);
      // Its commands have ended when they have answered: Windows removes no folder with a file that
      // runs.
      await vi.waitFor(
        async () => expect((await rows(elsewhere))[0]).toEqual(["claude 2.1.349", true]),
        { timeout: 10_000 },
      );
    });

    it("goes on when a command cannot even be started, and asks again in a while", async () => {
      const on = actions() as unknown as {
        toolAgain: number;
        toolAnswer: (
          question: string,
          read: () => Promise<{ value: string; again: number }>,
        ) => { value: string | undefined; pending: Promise<void> | null };
      };
      on.toolAgain = 0;
      const failed = on.toolAnswer("version /bin/x", async () => {
        throw new Error("EMFILE");
      });
      await failed.pending;
      expect(failed.value).toBeUndefined();
      const next = on.toolAnswer("version /bin/x", async () => ({ value: "x 1", again: 0 }));
      await next.pending;
      expect(next.value).toBe("x 1");
    });

    it("asks for the login only while the first run shows, and runs nothing with external agents off", async () => {
      play("claude", { ...CLAUDE, [STATUS]: say(JSON.stringify({ loggedIn: true })) });
      const on = actions();
      await vi.waitFor(
        async () => expect((await rows(on, false))[0]).toEqual(["claude 2.1.349", null]),
        {
          timeout: 10_000,
        },
      );
      expect(asked()).toEqual(["claude --version"]);
      rmSync(calls);
      process.env.LEMON_EXTERNAL_PROVIDERS = "off";
      expect(await rows(actions())).toEqual([
        [null, null],
        [null, null],
        [null, null],
      ]);
      await new Promise((done) => setTimeout(done, 300));
      expect(asked()).toEqual([]);
    });

    it("does not take a command from the workspace's own folder", async () => {
      play("claude", CLAUDE);
      Object.assign(vscode.workspace, {
        workspaceFolders: [{ uri: vscode.Uri.file(base), name: "w", index: 0 }],
      });
      try {
        expect((await rows(actions()))[0]).toEqual([null, null]);
      } finally {
        Object.assign(vscode.workspace, { workspaceFolders: undefined });
      }
    });
  },
);
