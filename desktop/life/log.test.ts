import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crashOf, Log } from "./log.ts";

const MODULE = pathToFileURL(fileURLToPath(new URL("./log.ts", import.meta.url))).href;
const windows = process.platform === "win32";
let root = "";
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "lemon-log-"))));
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

const read = (name: string) => {
  const file = join(root, "logs", name);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};
/** The sentences of a file. Fails for a line that does not begin with a time. */
const said = (name = "window.log") =>
  read(name)
    .split("\n")
    .slice(0, -1)
    .map((line) => {
      const [, sentence] = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ (.*)$/.exec(line) ?? [];
      expect(sentence, line).toBeDefined();
      return sentence;
    });
/** Runs `script` in a program of its own, with `log` and `tellCrashes` of this module. */
function program(script: string) {
  const start = `import { Log, tellCrashes } from ${JSON.stringify(MODULE)};
    const log = new Log({ root: process.argv[1], limit: Number(process.argv[2]) });`;
  const more = ["--input-type=module", "-e", start + script, root, "40000"];
  return [process.execPath, more] as const;
}

describe("the log of the window's program", () => {
  it("has the time and the sentence of each line, and nothing of a text that is no JSON", () => {
    const log = new Log({ root, now: () => Date.UTC(2027, 0, 15, 8, 0, 9, 700) });
    log.say("The page is gone.\nIts output\nfollows");
    log.say(" \n");
    let broken = "";
    for (const text of ['{"key": the secret}', "the secret", '{"key": "the secret']) {
      try {
        JSON.parse(text);
      } catch (error) {
        broken = `The settings could not be read: ${String(error)}`;
        log.say(broken);
      }
    }
    log.say("a".repeat(2_000));
    expect(read("window.log").split("\n")[0]).toBe("2027-01-15T08:00:09Z The page is gone.");
    const lines = said();
    expect(lines.at(-1)).toBe(`${"a".repeat(1_000)}…`);
    expect(lines.slice(1, -1).every((line) => line?.startsWith("The settings could not"))).toBe(
      true,
    );
    expect(lines.length).toBeGreaterThan(3);
    expect(read("window.log")).not.toMatch(/secret|output/);
  });

  it("counts a sentence that comes again within a minute", () => {
    vi.useFakeTimers();
    const log = new Log({ root });
    for (let n = 0; n < 5; n += 1) log.say("No news.");
    log.say("Something else.");
    expect(said()).toEqual(["No news.", "Something else."]);
    // Nobody says anything any more, and the count is written.
    vi.advanceTimersByTime(60_000);
    expect(said().slice(2)).toEqual(["No news. (4 more times)"]);
    vi.advanceTimersByTime(30_000);
    log.say("No news.");
    log.end();
    expect(said().slice(3)).toEqual(["No news. (1 more time)"]);
    vi.advanceTimersByTime(600_000);
    log.say("No news.");
    expect(said().slice(4)).toEqual(["No news."]);
  });

  it("begins a new file when one is full, and keeps one old one", () => {
    const log = new Log({ root, limit: 400 });
    for (let n = 0; n < 100; n += 1) log.say(`Sentence ${n}.`);
    expect(readdirSync(join(root, "logs")).sort()).toEqual(["window.log", "window.old.log"]);
    const sizes = ["window.log", "window.old.log"].map((name) =>
      statSync(join(root, "logs", name)),
    );
    for (const { size } of sizes) expect(size).toBeLessThanOrEqual(400);
    const all = [...said("window.old.log"), ...said()];
    expect(all).toEqual(all.map((_, n) => `Sentence ${100 - all.length + n}.`));
  });

  it("goes on when it cannot be written, and does not bring back a folder that is gone", () => {
    writeFileSync(join(root, "logs"), "no folder");
    const log = new Log({ root });
    log.say("Nobody reads this.");
    rmSync(root, { recursive: true });
    log.say("Nor this.");
    log.end();
    expect(existsSync(root)).toBe(false);
    mkdirSync(root);
  });

  it.skipIf(windows)("is for this person alone, and goes on after half a line", () => {
    const log = new Log({ root });
    log.say("One.");
    const file = join(root, "logs", "window.log");
    expect(statSync(join(root, "logs")).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    writeFileSync(file, read("window.log").slice(0, -3));
    new Log({ root }).say("Two.");
    expect(said()).toEqual(["On", "Two."]);
  });

  it("loses no line and breaks none when two programs write", async () => {
    const [command, args] = program(`
      const who = process.argv[3];
      for (let n = 0; n < 200; n += 1) log.say(\`\${who} says \${n} \${"x".repeat(40)}\`);`);
    const both = ["one", "two"].map((who) =>
      spawn(command, [...args, who], { stdio: ["ignore", "ignore", "inherit"] }),
    );
    const codes = await Promise.all(both.map((child) => once(child, "exit")));
    expect(codes.map(([code]) => code)).toEqual([0, 0]);
    const lines = [...said("window.old.log"), ...said()];
    for (const who of ["one", "two"]) {
      const own = lines.filter((line) => line?.startsWith(`${who} says`));
      expect(own.map((line) => Number(line?.split(" ")[2]))).toEqual([...Array(200).keys()]);
    }
  });
});

describe("a crash of the window's program", () => {
  it("is named by its place, and only an error of the engine by its text", () => {
    expect(crashOf(new TypeError("x is not a function"))).toMatch(
      /^TypeError: x is not a function, at .*log\.test\.ts/,
    );
    const denied = Object.assign(new Error("EACCES: permission denied, open 'a'"), {
      code: "EACCES",
    });
    expect(crashOf(denied)).toContain("EACCES: permission denied, open 'a'");
    expect(crashOf(new Error("Rename the secret task"))).toMatch(/^Error, at .*log\.test\.ts/);
    expect(crashOf("the secret")).toBe("something that is no error");
  });

  it("is told, and the program ends as it would have", () => {
    const [command, args] = program(`
      tellCrashes(process, (line) => log.say(line));
      setTimeout(() => { throw new Error("the secret"); }, 10);`);
    const { status, stderr } = spawnSync(command, args, { encoding: "utf8" });
    expect(status).toBe(1);
    expect(stderr).toContain("the secret");
    expect(said()).toEqual([expect.stringMatching(/^The window's program crashed: Error, at /)]);
  });

  it("is told also for a promise nobody waits for", () => {
    const [command, args] = program(`
      tellCrashes(process, (line) => log.say(line));
      void Promise.reject(new RangeError("too far"));
      setTimeout(() => log.say("Goes on."), 10);`);
    expect(spawnSync(command, args).status).toBe(0);
    const [failed, after] = said();
    expect(failed).toMatch(/^Something in the window's program failed: RangeError: too far, at /);
    expect(after).toBe("Goes on.");
  });
});
