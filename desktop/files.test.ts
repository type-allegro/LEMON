// A file that another program has open for a moment (docs/desktop.md section 16.1).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isHeld, patiently, patientlySync } from "./files.ts";

export const isWindows = process.platform === "win32";

/**
 * Holds a file as a virus scanner does, sharing nothing (Windows), until it is let go or `ms` are
 * over. It is a thread of its own, so that it lets go also while the test's own one stands still.
 */
export async function holds(file: string, ms = 60_000): Promise<() => Promise<void>> {
  const worker = new Worker(
    `const { closeSync, openSync } = require("node:fs");
     const { parentPort, workerData } = require("node:worker_threads");
     // UV_FS_O_EXLOCK of libuv, which Node hands on: read, and share nothing.
     const fd = openSync(workerData.file, 0x10000000);
     parentPort.postMessage("held");
     const end = () => { clearTimeout(timer); closeSync(fd); parentPort.close(); };
     const timer = setTimeout(end, workerData.ms);
     parentPort.once("message", end);`,
    { eval: true, workerData: { file, ms } },
  );
  const over = new Promise<void>((done) => worker.once("exit", () => done()));
  await new Promise((done, fail) => worker.once("message", done).once("error", fail));
  return () => {
    worker.postMessage("let go");
    return over;
  };
}

const busy = (code = "EBUSY") => Object.assign(new Error("held"), { code });

/** Work that finds its file held `times` times, and how often it was tried. */
function work(times: number, code?: string) {
  const tried = { times: 0 };
  const once = () => {
    if (++tried.times <= times) throw busy(code);
    return "done";
  };
  return { tried, once, later: async () => once() };
}

describe("a file that another program holds", () => {
  it.each(["EBUSY", "EPERM", "EACCES"])("is tried again on Windows after %s", async (code) => {
    const slept: number[] = [];
    const options = {
      platform: "win32" as const,
      wait: async (ms: number) => void slept.push(ms),
    };
    const { tried, later } = work(4, code);
    expect(await patiently(later, options)).toBe("done");
    expect([tried.times, slept]).toEqual([5, [5, 10, 20, 40]]);
    const sync = work(4, code);
    expect(patientlySync(sync.once, { ...options, wait: () => undefined })).toBe("done");
    expect(sync.tried.times).toBe(5);
  });

  it("is given up after the time somebody waits, with the last answer", async () => {
    const slept: number[] = [];
    const wait = (ms: number) => void slept.push(ms);
    const options = { platform: "win32" as const, ms: 700 };
    const { tried, later, once } = work(1000);
    await expect(
      patiently(later, { ...options, wait: async (ms) => wait(ms) }),
    ).rejects.toMatchObject({ code: "EBUSY" });
    expect(slept.reduce((a, b) => a + b, 0)).toBe(700);
    expect(tried.times).toBe(slept.length + 1);
    slept.length = 0;
    expect(() => patientlySync(once, { ...options, wait })).toThrow("held");
    expect(slept.reduce((a, b) => a + b, 0)).toBe(700);
    // Nobody waits at all.
    tried.times = 0;
    await expect(patiently(later, { ...options, ms: 0 })).rejects.toThrow("held");
    expect(tried.times).toBe(1);
  });

  it("is one on Windows only, and only by these three answers", async () => {
    for (const [platform, code] of [
      ["linux", "EBUSY"],
      ["darwin", "EACCES"],
      ["win32", "ENOENT"],
      ["win32", "EEXIST"],
    ] as const) {
      const { tried, later, once } = work(1, code);
      await expect(patiently(later, { platform })).rejects.toMatchObject({ code });
      expect(tried.times).toBe(1);
      tried.times = 0;
      expect(() => patientlySync(once, { platform })).toThrow("held");
      expect(tried.times).toBe(1);
    }
    expect([isHeld(null, "win32"), isHeld(new Error("other"), "win32")]).toEqual([false, false]);
  });

  describe.runIf(isWindows)("of Windows itself", () => {
    let folder = "";
    let file = "";
    beforeEach(() => {
      folder = mkdtempSync(join(tmpdir(), "lemon held 파일 "));
      file = join(folder, "a.txt");
      writeFileSync(file, "text");
    });
    afterEach(() => rmSync(folder, { recursive: true, force: true }));

    it("is read as soon as it is free", async () => {
      await holds(file, 100);
      expect(() => readFileSync(file)).toThrow(/EBUSY/);
      expect(await patiently(() => readFile(file, "utf8"))).toBe("text");
      await holds(file, 100);
      expect(patientlySync(() => readFileSync(file, "utf8"))).toBe("text");
      const letGo = await holds(file);
      await expect(patiently(() => readFile(file), { ms: 50 })).rejects.toSatisfy(isHeld);
      await letGo();
      expect(readFileSync(file, "utf8")).toBe("text");
    });
  });
});
