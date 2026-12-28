// The many ways to write one path on Windows (docs/desktop.md sections 5.6, 6.3 and 12.7): with a
// large or a small drive letter, with slashes of both kinds, on a drive that stands for a folder and
// longer than 260 characters. One file stays one file, and no answer has the `\\?\` of Windows.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TEN, said, start, ten } from "../app/day.mjs";
import { ONLY_WINDOWS, ensureHost, git } from "./support.mjs";

if (!ONLY_WINDOWS) ensureHost();

/** Fails for an answer of the host in which a path has the prefix of Windows. */
function readsAll(at) {
  const { rpc } = at.client;
  at.client.rpc = async (...args) => {
    const answer = await rpc.apply(at.client, args);
    const text = JSON.stringify(answer) ?? "";
    assert.ok(!text.includes(String.raw`\\\\?\\`) && !text.includes("//?/"), `${args[0]}: ${text}`);
    return answer;
  };
}

const small = (path) => path[0].toLowerCase() + path.slice(1);
const slashes = (path) => path.replaceAll("\\", "/");

test("one file stays one, however a tool writes its path", { skip: ONLY_WINDOWS }, async (t) => {
  const at = await start(t, { "src/a.ts": TEN, "src/b.ts": TEN });
  readsAll(at);
  const claude = await at.talk("claude-code", "claude-0001");
  const codex = await at.talk("codex", "0a1b2c3d-0000-7000-8000-000000000001");
  const first = await claude.asked("Change the first lines");
  const second = await codex.asked("Change the last lines");
  const full = join(at.repo, "src", "a.ts");
  const lines = {};
  const next = (n) => ten(Object.assign(lines, { [n]: `line ${n}` }));
  await claude.writes("src/a.ts", next(1), { as: full });
  await claude.writes("src/a.ts", next(2), { as: small(full) });
  await claude.writes("src/a.ts", next(3), { as: slashes(full) });
  await claude.writes("src/a.ts", next(4), { as: `\\\\?\\${full}` });
  await claude.writes("src/a.ts", next(5), { as: join(at.repo, "SRC", "A.TS") });
  await claude.done();
  await codex.writes("src/b.ts", ten({ 9: "nine" }), {
    as: slashes(small(join(at.repo, "src/b.ts"))),
  });
  await codex.writes("src/b.ts", ten({ 9: "nine", 10: "ten" }), {
    as: join(at.repo, "src", "b.ts"),
  });
  await codex.done();
  await at.until([`${second} [codex] m src/b.ts +2 -2`, `${first} [claude-code] m src/a.ts +5 -5`]);
  await at.undo(at.some(first, "src/a.ts"));
  assert.equal(at.reads("src/a.ts"), TEN);
});

test("a project is one, however its folder is written", { skip: ONLY_WINDOWS }, async (t) => {
  const at = await start(t, { "src/a.ts": TEN });
  readsAll(at);
  const { repo } = at;
  for (const root of [
    small(repo),
    slashes(repo),
    `${repo}\\`,
    `\\\\?\\${repo}`,
    repo.toUpperCase(),
  ]) {
    const { id } = await at.client.rpc("journal.open", { root });
    assert.equal(id, at.project, root);
  }
  // The list has the projects a conversation called from: here with the small letter of a shell.
  const one = await at.talk("claude-code", "claude-0001", { cwd: small(repo) });
  await one.asked("Read a file");
  const { projects } = await at.client.rpc("app.state", {});
  assert.deepEqual(
    projects.map(({ root }) => root),
    [repo],
  );
});

/** Lets a free drive letter stand for `folder` until the test ends. */
function driveFor(t, folder) {
  const letter = [..."QRSTUVWXYZ"].find((one) => !existsSync(`${one}:\\`));
  assert.ok(letter, "a free letter");
  const subst = (...args) => spawnSync("subst.exe", args, { windowsHide: true, encoding: "utf8" });
  const made = subst(`${letter}:`, folder);
  assert.equal(made.status, 0, made.stdout + made.stderr);
  t.after(() => subst(`${letter}:`, "/d"));
  return `${letter}:\\`;
}

test("a project on a drive that stands for its folder", { skip: ONLY_WINDOWS }, async (t) => {
  let drive = "";
  const prepare = (repo) => (drive = driveFor(t, repo));
  const at = await start(t, { "src/a.ts": TEN }, { prepare });
  readsAll(at);
  // The folder and the drive are one project.
  assert.equal((await at.client.rpc("journal.open", { root: at.repo })).id, at.project);
  const one = await at.talk("claude-code", "claude-0001");
  const task = await one.asked("Change two lines");
  await one.writes("src/a.ts", ten({ 1: "one" }), { as: `${drive}src\\a.ts` });
  await one.writes("src/a.ts", ten({ 1: "one", 2: "two" }));
  await one.done();
  await at.until([`${task} [claude-code] m src/a.ts +2 -2`]);
  await at.undo(at.some(task, "src/a.ts"));
  assert.equal(readFileSync(`${drive}src\\a.ts`, "utf8"), TEN);
});

test("a file whose path has more than 260 characters", { skip: ONLY_WINDOWS }, async (t) => {
  const deep = `${"한글 folder with a long name/".repeat(8)}a.ts`;
  const prepare = (repo) => {
    // Without it git itself refuses such a file.
    git(repo, "config", "core.longpaths", "true");
    mkdirSync(join(repo, deep, ".."), { recursive: true });
    return repo;
  };
  const at = await start(t, { "src/a.ts": TEN }, { prepare });
  readsAll(at);
  assert.ok(join(at.repo, deep).length > 260);
  const one = await at.talk("claude-code", "claude-0001");
  const task = await one.asked("Write far below");
  await one.writes(deep, TEN);
  await one.writes(deep, ten({ 3: "three" }));
  await one.writes("src/a.ts", ten({ 1: "one" }));
  await one.done();
  await at.until([`${task} [claude-code] a ${deep} +10 -0; m src/a.ts +1 -1`]);
  const shown = await at.client.rpc("journal.file", { workspace: at.project, path: deep });
  assert.equal(shown.path, deep);
  await at.undo(at.some(task, deep, "src/a.ts"));
  assert.equal(existsSync(join(at.repo, deep)), false);
  assert.equal(at.reads("src/a.ts"), TEN);
  assert.deepEqual(said(await at.asked()), [
    `${task} [claude-code] a ${deep} +0 -0; m src/a.ts +0 -0 (back)`,
  ]);
});
