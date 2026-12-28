import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostError } from "../host/client.ts";
import type { Ask } from "../host/work.ts";
import { fileToOpen, wouldRun } from "./file.ts";

let base = "";
let root = "";
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "lemon file 파일 "));
  root = join(base, "repo");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(base, "wt"));
  writeFileSync(join(root, "src", "a.ts"), "a");
  writeFileSync(join(base, "wt", "b.ts"), "b");
  writeFileSync(join(base, "secret.txt"), "s");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** A host that says yes to everything, so that what is left is the window's own look. */
const ask = (async (method: string, params: { path: string; tree?: string }) =>
  method === "journal.file"
    ? { path: params.path, tree: params.tree }
    : { seq: 1, projects: [{ id: "p", root }] }) as unknown as Ask;

describe("the file that is opened", () => {
  it("is one of the project or of one of its worktrees", async () => {
    expect(await fileToOpen(ask, { project: "p", path: "src/a.ts" })).toBe(
      join(root, "src", "a.ts"),
    );
    const other = { project: "p", path: "b.ts", tree: "../wt" };
    expect(await fileToOpen(ask, other)).toBe(join(base, "wt", "b.ts"));
  });

  it("is never one outside, whatever the host said", async () => {
    await expect(fileToOpen(ask, { project: "p", path: "../secret.txt" })).rejects.toThrow(
      "not in",
    );
    await expect(fileToOpen(ask, { project: "q", path: "src/a.ts" })).rejects.toThrow("not in");
  });

  it("is not a link that leads out", async ({ skip }) => {
    try {
      symlinkSync(join("..", "secret.txt"), join(root, "out.txt"));
      symlinkSync(join("src", "a.ts"), join(root, "in.ts"));
    } catch (error) {
      skip(
        (error as NodeJS.ErrnoException).code === "EPERM",
        "this Windows makes no links to files",
      );
      throw error;
    }
    await expect(fileToOpen(ask, { project: "p", path: "out.txt" })).rejects.toThrow("not in");
    expect(await fileToOpen(ask, { project: "p", path: "in.ts" })).toBe(join(root, "in.ts"));
  });

  // Every person of Windows can make this link.
  it("is not in a folder that leads out", async () => {
    symlinkSync(join(base, "wt"), join(root, "out"), "junction");
    await expect(fileToOpen(ask, { project: "p", path: "out/b.ts" })).rejects.toThrow("not in");
  });

  it("is refused with the host's words", async () => {
    const refusing = (async () => {
      throw new HostError("invalid", "This folder is not a checkout of the project.", true);
    }) as Ask;
    const wanted = { project: "p", path: "a", tree: "../x" };
    await expect(fileToOpen(refusing, wanted)).rejects.toThrow("not a checkout");
  });
});

describe("a file the system would run", () => {
  it("is known by its ending", async () => {
    for (const [platform, name, runs] of [
      ["win32", "C:\\p\\build.CMD", true],
      ["win32", "C:\\p\\a.ts", false],
      ["win32", "C:\\p\\index.js", true],
      ["linux", "/p/x.desktop", true],
      ["linux", "/p/index.js", false],
      ["darwin", "/p/go.command", true],
    ] as const)
      expect(await wouldRun(name, platform), name).toBe(runs);
  });

  it("or because it is a program without one", async ({ skip }) => {
    skip(process.platform === "win32", "Windows knows a program by its ending only");
    const file = join(root, "tool");
    writeFileSync(file, "#!/bin/sh\n");
    expect(await wouldRun(file, "linux")).toBe(false);
    chmodSync(file, 0o755);
    expect(await wouldRun(file, "linux")).toBe(true);
  });
});
