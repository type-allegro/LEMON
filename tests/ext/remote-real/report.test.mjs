// node --test tests/ext/remote-real/report.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { journalSection, record } from "./report.mjs";

test("run.json says which commit, which VSIX files and whether real agents the pictures are of", () => {
  const vsix = {
    laptop: { file: "lemon-linux-x64.vsix", sha256: "aa" },
    desktop: { file: "lemon-win32-x64.vsix", sha256: "bb" },
  };
  const run = {
    commit: "c0ffee",
    real: false,
    started: 1_797_938_261_000,
    ended: 1_797_938_527_500,
  };
  assert.deepEqual(JSON.parse(record({ ...run, vsix })), {
    commit: "c0ffee",
    real: false,
    started: "2026-12-22T11:17:41.000Z",
    ended: "2026-12-22T11:22:07.500Z",
    vsix,
  });
  assert.equal(JSON.parse(record({ ...run, real: true, vsix })).real, true);
});

test("the journal of the desktop stands beside the pictures of the session and of the Run", () => {
  const at = 1_797_938_261_000;
  const row = (id, session, kind, summary) => ({ id, at, session, kind, summary });
  const text = journalSection({
    first: { session: 1 },
    run: { number: 1, sessions: [2, 3], events: [{ seq: 4, at, kind: "run.approved" }] },
    journal: {
      rows: [
        row(8, 1, "approval", "Approved: Run node tools/mark.js approved"),
        row(20, 3, "command", "npm test | tail"),
      ],
      counted: { 1: { edit: 11 } },
    },
  }).join("\n");
  const [session, run] = text.split("### Run #1");
  assert.match(
    session,
    /\| #8 \| 11:17:41 \| #1 \| approval \| Approved: Run node tools\/mark\.js approved \|/,
  );
  assert.match(session, /only counted: session #1: 11 × edit\./);
  assert.doesNotMatch(session, /npm test/);
  assert.match(run, /\| #4 \| 11:17:41 \| run\.approved \|/);
  assert.match(run, /\| #20 \| 11:17:41 \| #3 \| command \| npm test \\\| tail \|/);
  assert.doesNotMatch(run, /only counted/);
});
