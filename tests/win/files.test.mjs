// What Windows does with files and no other system (docs/desktop.md sections 12.7 to 12.9): line ends
// that git changes, files that another program holds or that are read-only, and a watched folder that
// goes away. An undo gives back the very bytes, or says which file it left as it was.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { TEN, files, said, start, ten } from "../app/day.mjs";
import { holdOpen } from "./hold.mjs";
import { ONLY_WINDOWS, ensureHost, git, waitFor } from "./support.mjs";

if (!ONLY_WINDOWS) ensureHost();

const crlf = (text) => text.replaceAll("\n", "\r\n");

test(
  "a checkout with CRLF counts lines and gets its bytes back",
  { skip: ONLY_WINDOWS },
  async (t) => {
    const prepare = (repo) => {
      // As the installer of git sets it up: LF in the commit, CRLF in the folder.
      git(repo, "config", "core.autocrlf", "true");
      for (const name of ["a.ts", "b.ts", "mixed.ts"]) rmSync(join(repo, "src", name));
      git(repo, "checkout", "-q", "--", ".");
      return repo;
    };
    const seeds = { "src/a.ts": TEN, "src/b.ts": TEN, "src/mixed.ts": TEN };
    const at = await start(t, seeds, { prepare });
    assert.equal(at.reads("src/a.ts"), crlf(TEN));
    // One line that an editor of another system wrote.
    const mixed = crlf(TEN).replace("4\r\n", "4\n");
    writeFileSync(join(at.repo, "src/mixed.ts"), mixed);
    const one = await at.talk("claude-code", "claude-0001");
    const task = await one.asked("Change some lines");
    // The tool reads and tells LF, and writes the line ends that it found.
    await one.writes("src/a.ts", crlf(ten({ 2: "two" })), { old: TEN });
    await one.writes("src/b.ts", crlf(ten({ 1: "one", 10: "ten" })));
    await one.writes("src/mixed.ts", mixed.replace("7\r\n", "seven\r\n"));
    await one.done();
    await at.until([
      `${task} [claude-code] m src/a.ts +1 -1; m src/b.ts +2 -2; m src/mixed.ts +1 -1`,
    ]);
    await at.undo(at.some(task, "src/a.ts", "src/b.ts", "src/mixed.ts"));
    assert.equal(at.reads("src/a.ts"), crlf(TEN));
    assert.equal(at.reads("src/b.ts"), crlf(TEN));
    assert.equal(at.reads("src/mixed.ts"), mixed);
  },
);

/** What is in the folder of the sources: nothing of a write that did not end. */
const names = (at) => readdirSync(join(at.repo, "src")).sort();

/** One task that changed two files, with a preview of its undo. */
async function changed(t) {
  const at = await start(t, { "src/a.ts": TEN, "src/b.ts": TEN });
  const one = await at.talk("claude-code", "claude-0001");
  const task = await one.asked("Change two files");
  for (const name of ["src/a.ts", "src/b.ts"]) await one.writes(name, ten({ 1: "one" }));
  await one.done();
  return { ...at, task };
}

test(
  "a file that another program holds is named and stays whole",
  { skip: ONLY_WINDOWS },
  async (t) => {
    const at = await changed(t);
    const held = await holdOpen(join(at.repo, "src", "a.ts"));
    try {
      const error = await at.undo(at.some(at.task, "src/a.ts")).then(
        () => null,
        (error) => error,
      );
      assert.match(error?.message ?? "", /src\/a\.ts/);
      assert.equal(at.reads("src/a.ts"), ten({ 1: "one" }));
      assert.deepEqual(names(at), ["a.ts", "b.ts"]);
    } finally {
      await held.stop();
    }
    await at.undo(at.some(at.task, "src/a.ts", "src/b.ts"));
    assert.deepEqual([at.reads("src/a.ts"), at.reads("src/b.ts")], [TEN, TEN]);
    assert.deepEqual(names(at), ["a.ts", "b.ts"]);
  },
);

test("a read-only file is named and stays as it is", { skip: ONLY_WINDOWS }, async (t) => {
  const at = await changed(t);
  const file = join(at.repo, "src", "a.ts");
  const attrib = (sign) => spawnSync("attrib.exe", [sign, file], { windowsHide: true });
  attrib("+R");
  t.after(() => attrib("-R"));
  // The other file goes back all the same.
  const { files, partial } = await at.undo(at.some(at.task, "src/a.ts", "src/b.ts"));
  assert.deepEqual([files, partial], [["src/b.ts"], ["src/a.ts"]]);
  assert.deepEqual([at.reads("src/a.ts"), at.reads("src/b.ts")], [ten({ 1: "one" }), TEN]);
  const error = await at.undo(at.some(at.task, "src/a.ts")).catch((error) => error);
  assert.match(error.message, /src\/a\.ts/);
  assert.equal(statSync(file).mode & 0o200, 0, "it is read-only as before");
  assert.deepEqual(names(at), ["a.ts", "b.ts"]);
  attrib("-R");
  await at.undo(at.some(at.task, "src/a.ts"));
  assert.equal(at.reads("src/a.ts"), TEN);
});

test("a watched folder can be removed and come back", { skip: ONLY_WINDOWS }, async (t) => {
  const at = await start(t, { "src/a.ts": TEN, "lib/b.ts": TEN });
  // What went before the host's first look at the folder is no change that it saw. It has looked once it
  // tells one of the person's, which it does when the file has rested for a second.
  let [tries, wrote] = [0, 0];
  const looked = async () => {
    if (Date.now() - wrote > 5_000) {
      writeFileSync(join(at.repo, "lib/b.ts"), ten({ 2: `try ${(tries += 1)}` }));
      wrote = Date.now();
    }
    return said(await at.asked()).length > 0;
  };
  await waitFor(looked, { timeout: 30_000, label: "the first look of the host" });
  const one = await at.talk("claude-code", "claude-0001");
  const task = await one.asked("Change a line");
  await one.writes("src/a.ts", ten({ 1: "one" }));
  // What goes within a tenth of a second of a call is not told as the person's.
  await delay(300);
  // Without a second try: LEMON keeps no folder in its place.
  const remove = (path) => rmSync(path, { recursive: true, maxRetries: 0 });
  remove(join(at.repo, "src"));
  assert.equal(existsSync(join(at.repo, "src")), false);
  /** Waits until the page has these sets and these open files. */
  const shows = async (...wanted) => {
    let last;
    const same = async () => {
      const answer = await at.asked();
      last = [said(answer), files(answer.files)];
      return JSON.stringify(last) === JSON.stringify(wanted);
    };
    await waitFor(same).catch(() => {});
    assert.deepEqual(last, wanted);
  };
  const own = "own [] m lib/b.ts +1 -1; d src/a.ts +0 -10";
  const open = ["m lib/b.ts +1 -1", "d src/a.ts +0 -10"];
  // The newest set comes first.
  await shows([own, `${task} [claude-code] m src/a.ts +1 -1`], open);
  await one.writes("src/c.ts", TEN);
  await one.done();
  await shows(
    [`${task} [claude-code] m src/a.ts +1 -1; a src/c.ts +10 -0`, own],
    [...open, "a src/c.ts +10 -0"],
  );
  remove(at.repo);
  assert.equal(existsSync(at.repo), false);
  // The host goes on and keeps what it knows of the project.
  const { projects } = await at.client.rpc("app.state", {});
  assert.deepEqual(
    projects.map(({ root }) => root),
    [at.repo],
  );
  const { events } = await at.client.rpc("app.events", { project: at.project, kinds: ["edit"] });
  assert.ok(events.some((event) => event.files.includes("src/c.ts")));
});
