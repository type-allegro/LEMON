// The B12 check of the run scenario (tests/ext/evidence/driver/keys.cjs): no text of the Changes tab is
// a bare catalog key, and the name of a file the tab lists is none.
//   node --test tests/ext/evidence/keys.test.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { bareKeys } = require("./driver/keys.cjs");

const files = ["README.md", "src/ledger.js", "test/ledger.test.js"];
const row = ["README.md", "test/", "ledger.test.js", "Codex · worktree b · Running npm tests"];

test("the name of a file the tab lists is not a key", () => {
  assert.deepEqual(bareKeys(row, files), []);
});

test("a key is found, alone, in a line and beside such a file", () => {
  assert.deepEqual(bareKeys([...row, "changes.footer.runApply"], files), [
    "changes.footer.runApply",
  ]);
  assert.deepEqual(bareKeys(["Run #1 · run.event.conflictTwo · nothing applied yet"], files), [
    "run.event.conflictTwo",
  ]);
});

test("the name of a file the tab does not list is still reported", () => {
  assert.deepEqual(bareKeys(["money.test.js"], files), ["money.test.js"]);
});
