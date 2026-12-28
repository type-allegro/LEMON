// The test helpers leave nothing in the temporary folder of the machine (docs/extension.md
// section 27.1): a child process that uses them with TMPDIR, TEMP and TMP on a folder of this test
// ends normally, with a failure and by a signal, and the folder is empty afterwards.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const support = pathToFileURL(resolve("tests", "ext", "support", "index.mjs")).href;

// The helpers use the temporary folder they are given unless it lies in the real home folder:
// on Windows, where it normally does, they use the Public folder instead (tests/ext/support).
// The folder of this test is made where they will use it, so that they make their folders in it.
const REAL_HOME = userInfo().homedir;
const insideRealHome = (path) => {
  const rel = relative(REAL_HOME, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
};
const machineTemp = realpathSync(tmpdir());
const named = process.env.LEMON_TEST_TEMP;
const base =
  named ||
  (process.platform === "win32" && insideRealHome(machineTemp) ? process.env.PUBLIC : machineTemp);
assert.ok(base, "a temporary folder outside the real home (PUBLIC is unset)");

/** What the child does with the helpers before it ends the way `ending` says. */
const CHILD = `
import { readdirSync } from "node:fs";
import { cleanup, makeRepo, scratch, write } from ${JSON.stringify(support)};
const hooks = [];
const clean = cleanup({ after: (fn) => hooks.push(fn) });
const root = clean.dir(scratch("tmpdir-root"));
const fixture = makeRepo();
write(fixture.repo, "src/b.txt", "more\\n");
const loose = scratch("tmpdir-loose");
console.log(JSON.stringify({ made: readdirSync(process.env.TMPDIR ?? process.env.TEMP).length, root, loose }));
const ending = process.env.ENDING;
if (ending === "normal") {
  for (const hook of hooks) await hook();
} else if (ending === "failure") {
  throw new Error("a test failed");
} else if (process.platform === "win32") {
  process.exit(3);
} else {
  process.kill(process.pid, "SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 5000));
}
`;

for (const ending of ["normal", "failure", "signal"]) {
  test(`the test helpers leave no folder in the temporary folder after a run that ends: ${ending}`, (t) => {
    const tmp = realpathSync(mkdtempSync(join(base, "lemon-tmpcheck-")));
    t.after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", CHILD], {
      encoding: "utf8",
      env: {
        ...process.env,
        TMPDIR: tmp,
        TEMP: tmp,
        TMP: tmp,
        ...(named ? { LEMON_TEST_TEMP: tmp } : {}),
        ENDING: ending,
        LEMON_EXTERNAL_PROVIDERS: "off",
      },
    });
    const made = JSON.parse(run.stdout.trim().split("\n")[0]);
    assert.ok(made.made > 0, "the helpers made folders in the temporary folder: " + run.stdout);
    assert.deepEqual(readdirSync(tmp), [], `folders left after a run that ends: ${ending}`);
    if (ending === "normal") assert.equal(run.status, 0, run.stderr);
    else assert.notEqual(run.status, 0, "the child ended in a failure");
  });
}
