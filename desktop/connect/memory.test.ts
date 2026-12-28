// The memory disk of memoryDisk.ts against the real disk (docs/extension.md section 4.15): the
// same operations give the same answers. Only the real operations it compares are inside the test:
// `node:fs/promises` is imported here, once, when the file loads.
import { Buffer } from "node:buffer";
import * as real from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { MemoryDisk, memoryPromises } from "../testing/memoryDisk.ts";

// ---------------------------------------------------------------------- the disk against the real one

type Promises = typeof import("node:fs/promises");

/** The same operations on `fs` under `base`: each answer, or the code of the error it threw. */
async function script(fs: Promises, base: string): Promise<unknown[]> {
  const out: unknown[] = [];
  const at = (...parts: string[]) => join(base, ...parts);
  const step = async (run: () => Promise<unknown>) => {
    try {
      out.push(await run());
    } catch (error) {
      out.push((error as NodeJS.ErrnoException).code);
    }
  };
  // Whether `mkdir` created a folder (on Windows the real one answers it in the `\?\` form).
  const created = (path: string | undefined) => path !== undefined;
  await step(() => fs.readFile(at("a", "x.json")));
  await step(() => fs.writeFile(at("a", "x.json"), "{}"));
  await step(async () => created(await fs.mkdir(at("a", "b", "c"), { recursive: true })));
  await step(async () => created(await fs.mkdir(at("a", "b"), { recursive: true })));
  await step(() => fs.mkdir(at("a", "b")));
  await step(() => fs.writeFile(at("a", "b", "x.json"), "{\r\n}"));
  await step(async () => (await fs.readFile(at("a", "b", "x.json"))).toString("base64"));
  await step(() => fs.readFile(at("a", "b", "x.json"), "utf8"));
  await step(async () => (await fs.stat(at("a", "b"))).isDirectory());
  await step(async () => (await fs.stat(at("a", "b", "x.json"))).isFile());
  await step(() => fs.stat(at("a", "nothing")));
  await step(() => fs.writeFile(at("a", "b", "x.json.1.tmp"), "new"));
  await step(() => fs.rename(at("a", "b", "x.json.1.tmp"), at("a", "b", "x.json")));
  await step(() => fs.readFile(at("a", "b", "x.json"), "utf8"));
  await step(() => fs.rename(at("a", "b", "gone"), at("a", "b", "x.json")));
  // The modes, links and refusals that Connect looks at.
  const file = at("a", "b", "x.json");
  const mode = async (path: string) => (await fs.lstat(path)).mode & 0o777;
  await step(() => mode(file));
  await step(() => fs.chmod(file, 0o600));
  await step(() => mode(file));
  await step(() => fs.writeFile(file, "kept"));
  await step(() => mode(file));
  await step(async () => (await fs.lstat(file)).isSymbolicLink());
  await step(async () => (await fs.lstat(file)).uid === (await fs.stat(base)).uid);
  await step(() => fs.readlink(file));
  await step(async () => relative(await fs.realpath(base), await fs.realpath(file)));
  await step(() => fs.realpath(at("a", "nothing")));
  await step(() => fs.writeFile(file, "again", { flag: "wx" }));
  await step(() => fs.writeFile(at("a", "b", "own"), "1", { flag: "wx", mode: 0o600 }));
  await step(() => mode(at("a", "b", "own")));
  await step(() => fs.rename(at("a", "b", "own"), file));
  await step(() => mode(file));
  await step(() => fs.access(file, fs.constants.W_OK));
  await step(() => fs.chmod(file, 0o400));
  await step(() => fs.access(file, fs.constants.R_OK));
  await step(() => fs.access(at("a", "nothing"), fs.constants.W_OK));
  await step(() => fs.chmod(file, 0o644));
  await step(async () =>
    (await fs.readdir(at("a"), { recursive: true, withFileTypes: true }))
      .map((e) => `${relative(base, join(e.parentPath, e.name))} ${e.isDirectory()}`)
      .sort(),
  );
  await step(async () => (await fs.readdir(at("a"))).sort());
  await step(() => fs.rmdir(at("a", "b")));
  await step(() => fs.rmdir(at("a", "b", "c")));
  await step(() => fs.rmdir(at("a", "b", "c")));
  await step(() => fs.rm(at("a", "b", "x.json"), { force: true }));
  await step(() => fs.rm(at("a", "b", "x.json"), { force: true }));
  await step(() => fs.rm(at("a", "b", "x.json")));
  await step(() => fs.rmdir(at("a", "b")));
  await step(async () => (await fs.readdir(at("a"))).length);
  await step(() => fs.rm(at("a"), { recursive: true, force: true }));
  await step(() => fs.stat(at("a")));
  return out;
}

describe("the memory disk", () => {
  it("answers the operations Connect, Disconnect and the sandbox use as the real disk does", async () => {
    const base = await real.mkdtemp(join(tmpdir(), "lemon-memory-check-"));
    try {
      const own = new MemoryDisk(join(tmpdir(), `lemon-memory-own-${process.pid}`));
      const expected = await script(real, base);
      const memory = memoryPromises(own, real);
      expect(await script(memory, await memory.mkdtemp(join(own.root, "x-")))).toEqual(expected);
      expect(expected).toContain("ENOTEMPTY");
      expect(own.served).toBeGreaterThan(20);
    } finally {
      await real.rm(base, { recursive: true, force: true });
    }
  });

  it("serves only its own paths, and refuses a rename between it and the real disk", async () => {
    const own = new MemoryDisk(join(tmpdir(), "lemon-memory-own"));
    const calls: string[] = [];
    const actual = {
      readFile: async (path: string) => {
        calls.push(path);
        return Buffer.from("real");
      },
      rename: async () => undefined,
    };
    const fs = memoryPromises(own, actual as unknown as Promises);
    const outside = join(tmpdir(), "lemon-memory-own-not", "x");
    expect((await fs.readFile(outside)).toString()).toBe("real");
    expect(calls).toEqual([outside]);
    await expect(fs.readFile(join(own.root, "x"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.rename(join(own.root, "x"), outside)).rejects.toMatchObject({ code: "EXDEV" });
    expect(own.paths()).toEqual([]);
  });
});
