// A file that the person saves in the file view (docs/inside.md section 10): it is written only while it
// is what the view read, and the journal tells it as a change of theirs. With the real host program.
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { refusalOf, textOf } from "./record.mjs";
import { appHost, attachWindow, ensureHost, makeRepo } from "./support.mjs";

ensureHost();

const FIRST = "alpha one\nbeta two\ngamma three\n";
const NEXT = FIRST.replace("beta two", "beta 2");
const links = process.platform === "win32" ? "Links need a right of their own on Windows" : false;

/** A project on screen, as the file view has it. */
async function desk(t) {
  const { root, client, clean } = await appHost(t);
  const window = await attachWindow(t, root);
  const { dir, repo } = makeRepo({ "src/a.txt": FIRST });
  clean.dir(dir);
  const { id: project } = await client.rpc("journal.open", { root: repo });
  await window.set({ project });
  let saves = 0;
  const paramsOf = async (path, text, more) => {
    const was = more?.was ?? (await hashOf(path));
    return { project, path, text, change: `save-${saves++}`, ...more, was };
  };
  const hashOf = async (path) =>
    (await client.rpc("journal.file", { workspace: project, path })).hash;
  return {
    client,
    dir,
    repo,
    project,
    hashOf,
    file: join(repo, "src/a.txt"),
    save: async (path, text, more) => client.rpc("file.write", await paramsOf(path, text, more)),
    refused: async (path, text, more) => {
      const { kind, code } = await refusalOf(
        client,
        "file.write",
        await paramsOf(path, text, { was: "0".repeat(64), ...more }),
      );
      return [kind, code];
    },
    /** The changes that the journal tells as those of the person. */
    own: async () => {
      const { events } = await client.rpc("journal.since", {
        workspace: project,
        after: 0,
        limit: 500,
      });
      return events.filter((event) => event.kind === "edit" && event.actor === "person");
    },
  };
}

test("a save is on the disk, and the journal tells it at once and once", async (t) => {
  const at = await desk(t);
  if (process.platform !== "win32") chmodSync(at.file, 0o755);
  const saved = await at.save("src/a.txt", NEXT);
  assert.equal(textOf(at.file), NEXT);
  assert.deepEqual(saved, { hash: await at.hashOf("src/a.txt"), size: Buffer.byteLength(NEXT) });
  if (process.platform !== "win32") assert.equal(statSync(at.file).mode & 0o777, 0o755);
  assert.deepEqual(readdirSync(join(at.repo, "src")), ["a.txt"]);

  const told = await at.own();
  assert.equal(told.length, 1);
  assert.equal(told[0].summary, "Saved src/a.txt (+1 -1)");
  // The look at the project on screen finds the same text, and tells nothing more.
  await delay(3000);
  assert.equal((await at.own()).length, 1);
});

test("the same change again answers what it did and writes nothing", async (t) => {
  const at = await desk(t);
  const was = await at.hashOf("src/a.txt");
  const first = await at.save("src/a.txt", NEXT, { was, change: "once" });
  writeFileSync(at.file, "written since\n");
  assert.deepEqual(await at.save("src/a.txt", NEXT, { was, change: "once" }), first);
  assert.equal(textOf(at.file), "written since\n");
  const other = await at.refused("src/a.txt", FIRST, { was, change: "once" });
  assert.equal(other[0], "conflict");
});

test("two requests with one change write once", async (t) => {
  const at = await desk(t);
  const was = await at.hashOf("src/a.txt");
  const both = await Promise.all(
    [1, 2].map(() => at.save("src/a.txt", NEXT, { was, change: "twice" })),
  );
  assert.deepEqual(both[0], both[1]);
  assert.equal((await at.own()).length, 1);
});

test("a file that is not what the view read is stale", async (t) => {
  const at = await desk(t);
  const was = await at.hashOf("src/a.txt");
  writeFileSync(at.file, "of an agent\n");
  assert.deepEqual(await at.refused("src/a.txt", NEXT, { was }), ["stale", "file.refused.changed"]);
  assert.equal(textOf(at.file), "of an agent\n");
  rmSync(at.file);
  assert.deepEqual(await at.refused("src/a.txt", NEXT, { was }), ["stale", "file.refused.gone"]);
  rmSync(join(at.repo, "src"), { recursive: true });
  assert.deepEqual(await at.refused("src/a.txt", NEXT, { was }), ["stale", "file.refused.gone"]);
});

test("a path that leads elsewhere is refused, and nothing is written", async (t) => {
  const at = await desk(t);
  const outside = join(at.dir, "outside.txt");
  writeFileSync(outside, "outside\n");
  for (const path of ["../outside.txt", outside, "src/../../outside.txt", "src//a.txt", ""]) {
    assert.equal((await at.refused(path, "x"))[0], "invalid", path);
  }
  for (const path of [".git/config", ".GIT/config", "sub/.git/hooks/pre-commit"]) {
    assert.deepEqual(await at.refused(path, "x"), ["invalid", "file.refused.git"], path);
  }
  mkdirSync(join(at.repo, "folder"));
  assert.deepEqual(await at.refused("folder", "x"), ["invalid", "file.refused.none"]);
  assert.equal(textOf(outside), "outside\n");
});

test("a link is refused, at the end of a path and on its way out", { skip: links }, async (t) => {
  const at = await desk(t);
  const outside = join(at.dir, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "b.txt"), "outside\n");
  symlinkSync(at.file, join(at.repo, "link.txt"));
  symlinkSync(outside, join(at.repo, "out"));
  symlinkSync(join(at.repo, ".git"), join(at.repo, "inner"));
  const was = await at.hashOf("src/a.txt");
  assert.deepEqual(await at.refused("link.txt", NEXT, { was }), ["invalid", "file.refused.link"]);
  assert.deepEqual(await at.refused("out/b.txt", NEXT), ["invalid", "file.refused.linkOut"]);
  assert.deepEqual(await at.refused("inner/config", NEXT), ["invalid", "file.refused.git"]);
  assert.equal(textOf(at.file), FIRST);
  assert.equal(textOf(join(outside, "b.txt")), "outside\n");
});

test("a text above 1 MB and what is no text are refused", async (t) => {
  const at = await desk(t);
  const was = await at.hashOf("src/a.txt");
  const most = "a".repeat(1024 * 1024);
  assert.deepEqual(await at.refused("src/a.txt", most + "a", { was }), [
    "invalid",
    "file.refused.tooLarge",
  ]);
  assert.deepEqual(await at.refused("src/a.txt", "a\0b", { was }), [
    "invalid",
    "file.refused.noText",
  ]);
  assert.equal(textOf(at.file), FIRST);
  assert.equal((await at.save("src/a.txt", most, { was })).size, most.length);
  assert.equal(textOf(at.file).length, most.length);
});

test("a save without a change writes nothing and tells nothing", async (t) => {
  const at = await desk(t);
  const { mtimeMs } = statSync(at.file);
  assert.equal((await at.save("src/a.txt", FIRST)).size, FIRST.length);
  assert.equal(statSync(at.file).mtimeMs, mtimeMs);
  assert.deepEqual(await at.own(), []);
});

test("a file that the person may not write stays as it is", { skip: links }, async (t) => {
  const at = await desk(t);
  const was = await at.hashOf("src/a.txt");
  chmodSync(at.file, 0o444);
  assert.deepEqual(await at.refused("src/a.txt", NEXT, { was }), [
    "invalid",
    "file.refused.unwritable",
  ]);
  assert.equal(textOf(at.file), FIRST);
});
