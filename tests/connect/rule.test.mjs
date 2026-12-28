// The rule file of Cursor from its beginning to its end (docs/desktop.md section 4.6): the real hook writes
// it with the first call in a project, and Disconnect, which is another program, finds it by the note
// of the hook and gives back every byte. Synthetic data only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PAYLOADS } from "../app/stand-in-host.mjs";
import { binary, ensureHost, runHook } from "../app/support.mjs";
import { WINDOWS, place } from "./support.mjs";

ensureHost();

const RULE = [".cursor", "rules", "lemonade.mdc"];
const { payload: PROMPT } = PAYLOADS.cursor.find((one) => one.event === "beforeSubmitPrompt");

/** A home with Cursor, and the host program where the window installs it. */
function installed(t) {
  const s = place(t).install(["cursor-agent"]);
  // As the window makes it: a hook writes into no folder that is open to others.
  chmodSync(s.root, 0o700);
  mkdirSync(join(s.root, "bin"));
  if (WINDOWS) copyFileSync(binary, s.program);
  else symlinkSync(binary, s.program);
  return s;
}

/** Cursor's hook with `/lemon app` in `folder`. */
async function calls(s, folder, n) {
  const payload = { ...PROMPT, conversation_id: `rule-${n}`, workspace_roots: [folder] };
  // On Windows a hook writes into no data folder outside the profile, and the one of these tests lies
  // beside the home.
  const env = { HOME: s.home, USERPROFILE: WINDOWS ? s.base : s.home };
  const { json, code } = await runHook(s.root, "cursor", payload, { env, program: s.program });
  assert.deepEqual([code, json], [0, { continue: true }]);
  assert.match(readFileSync(join(folder, ...RULE), "utf8"), /LEMON/);
}

/**
 * The projects of a person: one with names git does not show, a folder below another one, no git, and
 * one whose git never had such a file.
 */
function projects(s) {
  const git = join(s.base, "git 하나");
  const below = join(git, "apps", "[slug] 둘");
  const plain = join(s.base, "no git");
  const bare = join(s.base, "new");
  for (const folder of [below, plain, join(bare, ".git", "info")])
    mkdirSync(folder, { recursive: true });
  for (const one of [git, bare]) execFileSync("git", ["init", "-q", "--template=", one]);
  // Without an end of line, as an editor can leave it.
  s.write(join(git, ".git", "info", "exclude"), "*.log\n/mine");
  s.write(join(plain, ".cursor", "rules", "own.mdc"), "mine\n");
  return [git, below, plain, bare];
}

for (const all of [false, true])
  test(`every byte of the projects comes back with ${all ? "disconnectAll" : "Disconnect"}`, async (t) => {
    const s = installed(t);
    const folders = projects(s);
    const everything = () => [...folders, s.home].map((folder) => s.snapshot(folder));
    const then = everything();
    assert.deepEqual((await s.face().connect(["cursor"])).failed, []);
    for (const [n, folder] of folders.entries()) await calls(s, folder, n);
    // A second conversation in the same project changes nothing.
    const once = everything();
    for (const [n, folder] of folders.entries()) await calls(s, folder, n + 10);
    assert.deepEqual(everything(), once);
    // `git clean -x` takes a file that git does not show and leaves the line about it. The next call
    // writes the rule again and still knows how the file with the line was.
    for (const folder of [folders[0], folders[3]])
      rmSync(join(folder, ".cursor"), { recursive: true });
    for (const [n, folder] of folders.entries()) await calls(s, folder, n + 20);
    assert.deepEqual(everything(), once);
    const shown = execFileSync("git", ["-C", folders[0], "status", "--short", "-uall"], {
      encoding: "utf8",
    });
    assert.doesNotMatch(shown, /lemonade/, "git shows no rule");

    if (all) assert.deepEqual(await s.face().disconnectAll(), []);
    else assert.deepEqual((await s.face().disconnect(["cursor"])).failed, []);
    assert.deepEqual(everything(), then);
    assert.deepEqual(
      readdirSync(join(s.root, "connect", "cursor", "rules")),
      [],
      "no note is left",
    );
  });

test("a rule that the person changed stays, and Disconnect gives it to them: git shows it", async (t) => {
  const s = installed(t);
  const [git, , plain] = projects(s);
  const exclude = join(git, ".git", "info", "exclude");
  const lines = readFileSync(exclude);
  await s.face().connect(["cursor"]);
  // Another project is not there any more: a file has its name.
  await calls(s, plain, 0);
  rmSync(plain, { recursive: true });
  s.write(plain, "");
  await calls(s, git, 1);
  appendFileSync(join(git, ...RULE), "my own line\n");
  const changed = readFileSync(join(git, ...RULE), "utf8");
  await calls(s, git, 2);
  assert.equal(readFileSync(join(git, ...RULE), "utf8"), changed, "the next call leaves it alone");
  const { failed } = await s.face().disconnect(["cursor"]);
  assert.deepEqual(
    failed.map(({ path }) => path),
    [join(git, ...RULE)],
    "the screen names it",
  );
  assert.equal(readFileSync(join(git, ...RULE), "utf8"), changed);
  assert.deepEqual(readFileSync(exclude), lines);
  const shown = execFileSync("git", ["-C", git, "status", "--short", "-uall"], {
    encoding: "utf8",
  });
  assert.match(shown, /lemonade\.mdc/);
  assert.deepEqual(readdirSync(join(s.root, "connect", "cursor", "rules")), []);
});
