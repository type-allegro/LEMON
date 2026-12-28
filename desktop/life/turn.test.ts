import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inTurn } from "./turn.ts";

let root = "";
const file = () => join(root, "app", "starting");
/** Whether another one could go in now. */
const isFree = () => {
  const other = new DatabaseSync(file(), { timeout: 0 });
  try {
    other.exec("BEGIN EXCLUSIVE");
    return true;
  } catch {
    return false;
  } finally {
    other.close();
  }
};

/** Another program that goes in, says so, and then runs `script`. */
async function other(script: string): Promise<ChildProcess> {
  const enters = `const { DatabaseSync } = require("node:sqlite");
    const lock = new DatabaseSync(process.argv[1]);
    lock.exec("BEGIN EXCLUSIVE");
    console.log("in");`;
  const child = spawn(process.execPath, ["-e", enters + script, file()], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  await once(child.stdout, "data");
  return child;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lemon-turn-"));
  mkdirSync(join(root, "app"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")("programs that take the lock of the window", () => {
  it("are in alone, leave when they have it, and write nothing", () => {
    expect(inTurn(root, isFree)).toBe(false);
    expect(isFree()).toBe(true);
    expect(statSync(file()).size).toBe(0);
  });

  it("leave when it cannot be taken", () => {
    const failing = () => {
      throw new Error("no lock");
    };
    expect(() => inTurn(root, failing)).toThrow("no lock");
    expect(isFree()).toBe(true);
  });

  it("wait for the one that is in", async () => {
    await other(`setTimeout(() => {
      require("node:fs").writeFileSync(process.argv[1] + "-left", "");
      lock.close();
    }, 300);`);
    expect(inTurn(root, () => existsSync(`${file()}-left`))).toBe(true);
  });

  it("do not wait for one that was killed while it was in", async () => {
    const dead = await other("setInterval(() => {}, 1000);");
    dead.kill("SIGKILL");
    await once(dead, "exit");
    const from = Date.now();
    expect(inTurn(root, isFree)).toBe(false);
    expect(Date.now() - from).toBeLessThan(1_000);
  });

  it("go on when somebody is in for too long, and leave that one in", async () => {
    const slow = await other("setInterval(() => {}, 1000);");
    const said: string[] = [];
    const log = (line: string) => void said.push(line);
    expect(inTurn(root, () => "taken", { wait: 50, log })).toBe("taken");
    expect(isFree()).toBe(false);
    expect(said).toEqual([]);
    slow.kill("SIGKILL");
    await once(slow, "exit");
  });

  it("go on where no file can be made", () => {
    rmSync(join(root, "app"), { recursive: true });
    const said: string[] = [];
    const log = (line: string) => void said.push(line);
    expect(inTurn(root, () => "taken", { log })).toBe("taken");
    expect(said).toEqual(["No turn could be held: two starts at the same moment can both open."]);
  });

  const OTHERS: [string, () => void][] = [
    ["nothing", () => undefined],
    ["a short text", () => writeFileSync(file(), "of somebody")],
    ["a long text", () => writeFileSync(file(), "of somebody ".repeat(1_000))],
    ["a folder", () => mkdirSync(file())],
    ["a link to nothing", () => symlinkSync(join(root, "gone", "far"), file())],
  ];
  // Every one of them looks for a mark that another one left while it was in.
  it.each(OTHERS)(
    "are never in together, with %s at the place of the file",
    async (what, put) => {
      put();
      const script = `
      import { closeSync, openSync, unlinkSync } from "node:fs";
      import { inTurn } from ${JSON.stringify(join(import.meta.dirname, "turn.ts"))};
      const [root, kill] = process.argv.slice(1);
      let met = 0;
      for (let turn = 0; turn < 300; turn += 1)
        inTurn(root, () => {
          const mark = root + "/mark";
          try {
            closeSync(openSync(mark, "wx"));
          } catch {
            met += 1;
          }
          unlinkSync(mark);
          if (kill === "yes" && turn === 40) process.kill(process.pid, "SIGKILL");
        }, { wait: 30_000 });
      process.exit(met === 0 ? 0 : 3);`;
      const run = (kill: string) =>
        once(
          spawn(process.execPath, ["--input-type=module", "-e", script, root, kill], {
            stdio: "inherit",
          }),
          "exit",
        ) as Promise<[number | null, string | null]>;
      const ends = await Promise.all(
        Array.from({ length: 8 }, (_, n) => run(n % 4 ? "no" : "yes")),
      );
      expect(ends.map(([code, signal]) => code ?? signal).sort()).toEqual(
        [0, 0, 0, 0, 0, 0, "SIGKILL", "SIGKILL"].sort(),
      );
      if (what.endsWith("text")) expect(readFileSync(file(), "utf8")).toMatch(/^of somebody/);
    },
    60_000,
  );
});
