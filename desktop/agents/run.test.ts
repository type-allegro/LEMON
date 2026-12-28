// Commands run with a limit and without a window (docs/desktop.md sections 4.2 and 4.7).
import "../../tests/connect/guard.ts";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, describe, expect, it } from "vitest";
import { standIn } from "../../tests/connect/standin.ts";
import { ask, envWith, startOf, valueIn } from "./run.ts";

const base = mkdtempSync(join(tmpdir(), "lemon-run-"));
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

const { platform, env } = process;
const windows = platform === "win32";
/** The host program of this checkout, once it is built, in a folder these tests start programs from. */
const built = join(process.cwd(), "target", "debug", "lemonade-host.exe");
const ender = join(base, "lemonade-host.exe");
if (windows && existsSync(built)) {
  copyFileSync(built, ender);
  // A virus scanner looks at a new program before its first start, which would count as the answer's.
  execFileSync(ender, ["--version"], { windowsHide: true });
}
const run = (program: string, args: string[] = [], limit = 10_000, host = ender) =>
  ask({ program, args, env, platform, limit, host });

describe("ask", () => {
  it("gives the end code and both outputs, also in a folder with odd letters", async () => {
    const folder = join(base, "한글 & 100% (x)");
    const program = standIn(
      folder,
      "one",
      'console.log("out", process.argv.slice(2).join("|")); console.error("err"); process.exitCode = 3;',
    );
    const answer = await run(program, ["auth", "--status"]);
    expect(answer?.code).toBe(3);
    expect(answer?.out).toContain("out auth|--status");
    expect(answer?.out).toContain("err");
  });

  it("is null for a program that is not there", async () => {
    expect(await run(join(base, "nothing"))).toBeNull();
  });

  it.skipIf(windows && !existsSync(built))(
    "stops a program that is too slow, with what it started",
    async () => {
      const mark = join(base, "slow.txt");
      const program = standIn(
        join(base, "slow"),
        "slow",
        `import { writeFileSync } from "node:fs";
       setTimeout(() => writeFileSync(${JSON.stringify(mark)}, "still here"), 2500);`,
      );
      const began = Date.now();
      expect(await run(program, [], 1000)).toBeNull();
      expect(Date.now() - began).toBeLessThan(2300);
      await delay(2300);
      expect(existsSync(mark)).toBe(false);
    },
  );

  it.each([
    ["is missing", join(base, "none.exe")],
    ["ends with another code than 0", process.execPath],
    ["cannot be started at all", ""],
  ])("stops a program that is too slow when the host program %s", async (what, host) => {
    const mark = join(base, `${what}.txt`);
    const later = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(mark)}, "x"), 1300)`;
    expect(await run(process.execPath, ["-e", later], 400, host)).toBeNull();
    await delay(1300);
    expect(existsSync(mark)).toBe(false);
  });

  it("does not wait for something the program left running, and leaves it alone", async () => {
    // As cursor-agent does when it renews itself.
    const mark = join(base, "left.txt");
    const later = `require("node:fs"); setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(mark)}, "x"), 1500)`;
    const program = standIn(
      join(base, "left"),
      "left",
      `import { spawn } from "node:child_process";
       const child = spawn(process.execPath, ["-e", ${JSON.stringify(later)}], { stdio: ["ignore", "inherit", "inherit"], detached: true, windowsHide: true });
       child.unref();
       console.log("1.2.3");`,
    );
    const began = Date.now();
    expect(await run(program)).toMatchObject({ code: 0, out: "1.2.3\n" });
    expect(Date.now() - began).toBeLessThan(1400);
    await expect.poll(() => existsSync(mark), { timeout: 5000 }).toBe(true);
  });

  it("answers as soon as the output has what is looked for", async () => {
    const program = standIn(base, "early", 'console.log("here"); setTimeout(() => {}, 3000);');
    const began = Date.now();
    const until = (out: string) => out.includes("here");
    const answer = await ask({ program, args: [], env, platform, limit: 2500, until });
    expect(answer).toMatchObject({ code: null });
    expect(Date.now() - began).toBeLessThan(2400);
  });
});

describe("the start of a program", () => {
  const base = { program: "C:\\a b\\claude.cmd", args: ["auth", "status"], limit: 1 };

  it("opens no window on Windows, and goes through cmd.exe for a .cmd file only", () => {
    const start = startOf({ ...base, env: { SystemRoot: "D:\\Win" }, platform: "win32" });
    expect(start.program).toBe("D:\\Win\\System32\\cmd.exe");
    expect(start.args).toEqual(["/d", "/s", "/c", '""%LEMONADE_SCRIPT%" auth status"']);
    expect(start.options).toMatchObject({
      windowsHide: true,
      windowsVerbatimArguments: true,
      detached: false,
      env: { LEMONADE_SCRIPT: base.program },
    });
    const program = "C:\\a b\\claude.exe";
    const exe = startOf({ ...base, program, env: {}, platform: "win32" });
    expect([exe.program, exe.args]).toEqual([program, base.args]);
    expect(exe.options.windowsHide).toBe(true);
  });

  it("is a group of its own elsewhere, so that all of it can be stopped", () => {
    const start = startOf({ ...base, program: "/bin/claude", env: {}, platform: "linux" });
    expect(start).toMatchObject({ program: "/bin/claude", options: { detached: true } });
  });
});

describe("variables", () => {
  it("have one spelling on Windows, whatever its case", () => {
    const own = { Path: "a", HOME: "h" };
    expect(valueIn(own, "PATH", "win32")).toBe("a");
    expect(valueIn(own, "PATH", "linux")).toBeUndefined();
    expect(envWith(own, { PATH: "b" }, "win32")).toEqual({ HOME: "h", PATH: "b" });
    expect(envWith(own, { PATH: "b" }, "linux")).toEqual({ Path: "a", HOME: "h", PATH: "b" });
    expect(envWith(own, { HOME: undefined }, "linux")).toEqual({ Path: "a" });
  });
});
