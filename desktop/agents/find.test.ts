// Where the agents and their settings folders are looked for (docs/desktop.md sections 4.2, 4.7).
import "../../tests/connect/guard.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { standIn } from "../../tests/connect/standin.ts";
import { runningAgents, valuesIn } from "./processes.ts";
import { findProgram, pathFolders, usualFolders } from "./programs.ts";
import { fromLoginShell, readMarked, shellLine } from "./shell.ts";

const base = mkdtempSync(join(tmpdir(), "lemon-find-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("programs", () => {
  it("are found in the first folder that has them", async () => {
    const [one, two] = [join(base, "one"), join(base, "two 둘")];
    const second = standIn(two, "claude", "");
    mkdirSync(join(one, "claude"), { recursive: true });
    const find = () => findProgram("claude", [join(base, "gone"), one, two], process.platform);
    // A folder with the name is no program.
    expect(await find()).toBe(second);
    rmSync(join(one, "claude"), { recursive: true });
    const first = standIn(one, "claude", "");
    expect(await find()).toBe(first);
    expect(await findProgram("codex", [one, two], process.platform)).toBeNull();
  });

  it.runIf(process.platform === "win32")("are an .exe before a .cmd on Windows", async () => {
    const folder = join(base, "both");
    standIn(folder, "codex", "");
    // npm writes a script for `sh` without an ending beside it, which Windows cannot start.
    writeFileSync(join(folder, "codex"), "#!/bin/sh\n");
    expect(await findProgram("codex", [folder], "win32")).toBe(join(folder, "codex.cmd"));
    writeFileSync(join(folder, "codex.exe"), "");
    expect(await findProgram("codex", [folder], "win32")).toBe(join(folder, "codex.exe"));
  });

  it("have the right to run elsewhere", async ({ skip }) => {
    skip(process.platform === "win32", "a file has no right to run on Windows");
    const folder = join(base, "plain");
    mkdirSync(folder);
    writeFileSync(join(folder, "codex"), "", { mode: 0o644 });
    expect(await findProgram("codex", [folder], process.platform)).toBeNull();
  });

  it("are not looked for in a relative folder of PATH, which is one of a project", () => {
    expect(pathFolders("/a:bin::./b:/c d:~/x", "linux")).toEqual(["/a", "/c d"]);
    expect(pathFolders('C:\\a;"D:\\b c";bin; E:\\d ;', "win32")).toEqual([
      "C:\\a",
      "D:\\b c",
      "E:\\d",
    ]);
    expect(pathFolders(undefined, "linux")).toEqual([]);
  });

  it("have usual places on each system, all absolute", () => {
    const env = { LocalAppData: "D:\\L", APPDATA: "D:\\R" };
    const windows = usualFolders(env, "C:\\Users\\a", "win32");
    expect(windows).toContain("C:\\Users\\a\\.local\\bin");
    expect(windows).toContain("D:\\R\\npm");
    expect(windows).toContain("D:\\L\\cursor-agent");
    expect(windows).toContain("D:\\L\\Programs\\cursor\\resources\\app\\bin");
    expect(windows.every((folder) => win32.isAbsolute(folder))).toBe(true);
    const mac = usualFolders({}, "/Users/a", "darwin");
    expect(mac).toContain("/opt/homebrew/bin");
    expect(mac).toContain("/Applications/Cursor.app/Contents/Resources/app/bin");
    expect(mac).toContain("/Users/a/Applications/Cursor.app/Contents/Resources/app/bin");
    const linux = usualFolders({}, "/home/a", "linux");
    expect(linux[0]).toBe("/home/a/.local/bin");
    expect([...mac, ...linux].every((folder) => posix.isAbsolute(folder))).toBe(true);
  });
});

describe("the login shell", () => {
  const names = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"] as const;

  it("is asked for named values only, in quotes that every shell reads", () => {
    const line = shellLine(names, "MARK");
    expect(line).toBe(
      `/bin/sh -c 'printf "%s" "MARK"; printf "%sMARK" "$CLAUDE_CONFIG_DIR" "$CODEX_HOME"'`,
    );
    // `!`, a backslash or another single quote mean something in csh or fish.
    expect(line.replace(/^[^']*'|'$/g, "")).not.toMatch(/['!\\]/);
    expect(line).not.toMatch(/\benv\b|\bset\b|\bexport\b/);
  });

  it("is read between the marks, whatever else it prints", () => {
    const read = (out: string) => readMarked(out, names, "M#");
    expect(read("welcome\nM#/a bM#/c\ndM#bye")).toEqual({
      CLAUDE_CONFIG_DIR: "/a b",
      CODEX_HOME: "/c\nd",
    });
    expect(read("M#M#/cM#")).toEqual({ CODEX_HOME: "/c" });
    expect(read("M#M#M#")).toEqual({});
    for (const cut of ["", "hello", "M#/a", "M#/aM#/c"]) expect(read(cut)).toBeNull();
  });

  it("has nothing to say on Windows and without a shell", async () => {
    expect(await fromLoginShell(names, { SHELL: "/bin/sh" }, "win32")).toEqual({});
    expect(await fromLoginShell(names, {}, "linux")).toEqual({});
    expect(await fromLoginShell(names, { SHELL: "bash" }, "linux")).toEqual({});
  });

  it("gives the values its start files set", async ({ skip }) => {
    skip(process.platform === "win32", "Windows has no login shell");
    const home = join(base, "home");
    mkdirSync(home);
    const profile = 'echo hello\nexport CODEX_HOME="/c d"\nexport SECRET=never\n';
    for (const name of [".profile", ".bash_profile", ".zprofile"])
      writeFileSync(join(home, name), profile);
    const env = { HOME: home, PATH: process.env.PATH, SHELL: "/bin/bash" };
    expect(await fromLoginShell(names, env, process.platform)).toEqual({ CODEX_HOME: "/c d" });
  });

  it("is not waited for longer than its limit", async ({ skip }) => {
    skip(process.platform === "win32", "Windows has no login shell");
    const home = join(base, "slow home");
    mkdirSync(home);
    writeFileSync(join(home, ".bash_profile"), "sleep 30\n");
    const env = { HOME: home, PATH: process.env.PATH, SHELL: "/bin/bash" };
    const began = Date.now();
    expect(await fromLoginShell(names, env, process.platform, 300)).toEqual({});
    expect(Date.now() - began).toBeLessThan(2000);
  });
});

describe("running agents", () => {
  const block = (...entries: string[]) => Buffer.from(entries.join("\0") + "\0");

  it("give the two values and nothing else of their environment", () => {
    const found = valuesIn(
      block(
        "ANTHROPIC_API_KEY=secret",
        "MY_CODEX_HOME=/no",
        "CODEX_HOME=/c 한",
        "CLAUDE_CONFIG_DIR=/d=e",
        "CODEX_HOMES=/no",
      ),
    );
    expect(found).toEqual([
      { variable: "CODEX_HOME", value: "/c 한" },
      { variable: "CLAUDE_CONFIG_DIR", value: "/d=e" },
    ]);
    expect(valuesIn(block("CODEX_HOME="))).toEqual([]);
    expect(valuesIn(Buffer.from("CODEX_HOME=/cut"))).toHaveLength(1);
    expect(valuesIn(Buffer.alloc(0))).toEqual([]);
  });

  it("are the claude and codex of this user, natively or under Node", async () => {
    const proc = join(base, "proc");
    const put = (pid: string, comm: string, cmdline: string[], ...env: string[]) => {
      mkdirSync(join(proc, pid), { recursive: true });
      writeFileSync(join(proc, pid, "comm"), comm + "\n");
      writeFileSync(join(proc, pid, "cmdline"), block(...cmdline));
      writeFileSync(join(proc, pid, "environ"), block("A=1", ...env));
    };
    put("1", "systemd", ["/sbin/init"], "CODEX_HOME=/not-an-agent");
    put("20", "claude", ["claude"], "CLAUDE_CONFIG_DIR=/one");
    put("21", "node", ["node", "/usr/lib/codex.js", "--x"], "CODEX_HOME=/two");
    put("22", "node-MainThread", ["node", "/usr/bin/claude"], "CLAUDE_CONFIG_DIR=/three");
    // What a person writes to an agent is not looked at.
    put("23", "node", ["node", "server.js", "claude"], "CLAUDE_CONFIG_DIR=/no");
    put("self", "claude", ["claude"], "CLAUDE_CONFIG_DIR=/no");
    mkdirSync(join(proc, "30"));
    const uid = process.getuid?.() ?? 0;
    const running = await runningAgents(proc, uid);
    expect(running.claude).toBe(true);
    expect(running.folders.map(({ value }) => value).sort()).toEqual(["/one", "/three", "/two"]);
    expect(await runningAgents(proc, uid + 1)).toEqual({ claude: false, folders: [] });
    expect(await runningAgents(join(base, "none"), uid)).toEqual({ claude: false, folders: [] });
  });

  it("are read from the real /proc", async ({ skip }) => {
    skip(process.platform !== "linux", "only Linux has a /proc");
    const script = join(base, "claude.js");
    writeFileSync(script, 'console.log("ready"); setInterval(() => {}, 1000);');
    const child = spawn(process.execPath, [script], {
      env: { CLAUDE_CONFIG_DIR: "/one 하나", SECRET: "hidden" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    try {
      await once(child.stdout, "data");
      // Only the entry of this child: the others can be agents of the person.
      const proc = join(base, "real proc");
      mkdirSync(proc);
      symlinkSync(`/proc/${child.pid}`, join(proc, String(child.pid)));
      expect(await runningAgents(proc, process.getuid?.() ?? 0)).toEqual({
        claude: true,
        folders: [{ variable: "CLAUDE_CONFIG_DIR", value: "/one 하나" }],
      });
    } finally {
      child.kill("SIGKILL");
    }
  });
});
