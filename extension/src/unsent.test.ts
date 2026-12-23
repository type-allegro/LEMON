// Records that wait for a host (docs/extension.md section 4.3).
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_UNSENT, MAX_UNSENT_BYTES, Unsent, type RecordParams } from "./unsent";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lemon-unsent-"));
  mkdirSync(join(root, "src"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const saved = (path: string, text: string): RecordParams => ({
  source: "vscode",
  payload: { root, path, text },
});
const commit = (sha: string): RecordParams => ({
  source: "git",
  payload: { root, sha, subject: "One", refs: "", files: [], at: 5 },
});
/** Writes a file whose time is `at`. */
const onDisk = (path: string, text: string, at: number) => {
  writeFileSync(join(root, path), text);
  utimesSync(join(root, path), at / 1000, at / 1000);
};
const all = async (unsent: Unsent) => {
  const out: RecordParams[] = [];
  for (let one = await unsent.next(); one; one = await unsent.next()) {
    out.push(one.params);
    one.done();
  }
  return out;
};

const T = 1_700_000_000_000;

describe("records no host took yet", () => {
  it("come out in their order, a save with the time it was made", async () => {
    const unsent = new Unsent();
    onDisk("src/a.ts", "one", T);
    unsent.add(saved("src/a.ts", "one"), T + 10);
    unsent.add(commit("abc1234"), T + 20);
    expect(unsent.size).toBe(2);
    expect(await all(unsent)).toEqual([
      { source: "vscode", payload: { root, path: "src/a.ts", text: "one", at: T + 10 } },
      commit("abc1234"),
    ]);
    expect(unsent.size).toBe(0);
  });

  it("stay until they were told", async () => {
    const unsent = new Unsent();
    unsent.add(commit("abc1234"), T);
    await unsent.next();
    expect(unsent.size).toBe(1);
    expect((await unsent.next())!.params).toEqual(commit("abc1234"));
  });

  it("hold one save of a file, the newest", async () => {
    const unsent = new Unsent();
    onDisk("src/a.ts", "two", T);
    unsent.add(saved("src/a.ts", "one"), T + 10);
    unsent.add(commit("abc1234"), T + 20);
    unsent.add(saved("src/a.ts", "two"), T + 30);
    expect(
      (await all(unsent)).map(({ payload }) => ("text" in payload ? payload.text : "")),
    ).toEqual(["", "two"]);
  });

  it("leave out a save whose file was written since, or is gone, and keep one with the same text", async () => {
    const unsent = new Unsent();
    onDisk("src/agent.ts", "the agent's", T + 60);
    onDisk("src/same.ts", "\uFEFFmine", T + 60);
    unsent.add(saved("src/agent.ts", "mine"), T);
    unsent.add(saved("src/gone.ts", "mine"), T);
    unsent.add(saved("src/same.ts", "mine"), T);
    expect(
      (await all(unsent)).map(({ payload }) => ("path" in payload ? payload.path : "")),
    ).toEqual(["src/same.ts"]);
  });

  it("compare a save with its file whatever the clock says, and by the time what is no UTF-8", async () => {
    const unsent = new Unsent();
    // The clock was set back, or the agent wrote within the same tick of the file system.
    onDisk("src/agent.ts", "the agent's", T - 60);
    unsent.add(saved("src/agent.ts", "mine"), T);
    // "é" of a file in Latin-1, which VS Code shows as text.
    for (const [path, at] of [
      ["src/latin.txt", T],
      ["src/written.txt", T + 60],
    ] as const) {
      writeFileSync(join(root, path), Buffer.from([0xe9]));
      utimesSync(join(root, path), at / 1000, at / 1000);
      unsent.add(saved(path, "é"), T);
    }
    expect(
      (await all(unsent)).map(({ payload }) => ("path" in payload ? payload.path : "")),
    ).toEqual(["src/latin.txt"]);
  });

  it("are bounded in number and in size: the oldest go", () => {
    const many = new Unsent();
    let left = 0;
    for (let i = 0; i < MAX_UNSENT + 3; i++) left += many.add(commit(`${1_000_000 + i}`), T + i);
    expect([left, many.size]).toEqual([3, MAX_UNSENT]);
    const large = new Unsent();
    const half = "x".repeat(MAX_UNSENT_BYTES / 2);
    expect(large.add(saved("src/a.ts", half), T)).toBe(0);
    expect(large.add(saved("src/b.ts", half), T)).toBe(0);
    expect(large.add(saved("src/c.ts", "x"), T)).toBe(1);
    expect(large.size).toBe(2);
  });
});
