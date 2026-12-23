// The B12 and B19 check of the claude scenario (tests/ext/evidence/driver/vias.cjs): a change stored
// by a command (docs/extension.md sections 13 and 18) names the command that wrote the file, never a
// declined or a later one. Synthetic events shaped like the journals of the stand-in runs.
//   node --test tests/ext/evidence/vias.test.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { names, vias } = require("./driver/vias.cjs");

const SED = "sed -i 's/Bus pass/Bus pass (monthly)/' data/expenses.json";
const HEREDOC = "cat > data/notes.txt <<'EOF'\nTotals are added in whole cents.\nEOF";

function command(id, at, text, { declined = false, session = 4 } = {}) {
  return {
    id,
    seq: id,
    session,
    at,
    summary: `Ran ${text.split("\n")[0]}`,
    detail: { kind: "command", command: text, declined, exitCode: declined ? null : 0 },
    confidence: null,
  };
}

function change(id, path, via, { session = 4, by = "a command", level = "command" } = {}) {
  return {
    id,
    seq: id,
    session,
    at: 0,
    summary: `Changed ${path} (+1 −1) by ${by}`,
    detail: { kind: "edit", path, added: 1, removed: 1, version: id, via },
    confidence: { level, percent: null, reason: { code: "confidence.command.line", text: by } },
  };
}

// The driven session's first turn: npm test runs, three commands are declined, then sed and the
// heredoc write the two files.
const turn = [
  command(208, 1000, "npm test"),
  command(217, 2000, "curl -s https://example.invalid/rates.json -o data/rates.json", {
    declined: true,
  }),
  command(235, 3000, "cat .env.example", { declined: true }),
  command(252, 4000, "touch ../outside-note.txt", { declined: true }),
  command(269, 5000, SED),
  command(281, 6000, HEREDOC),
  command(290, 7000, "git status --short"),
];

test("a command names a path alone, quoted, after > or ./, never as part of a longer path", () => {
  assert.equal(names(SED, "data/expenses.json"), true);
  assert.equal(names(HEREDOC, "data/notes.txt"), true);
  assert.equal(names("printf 'food\\n' >data/categories.txt", "data/categories.txt"), true);
  assert.equal(names("cp notes.txt './data/notes.txt'", "data/notes.txt"), true);
  assert.equal(names("cat data/notes.txt.bak", "data/notes.txt"), false);
  assert.equal(names("cat old/data/notes.txt", "data/notes.txt"), false);
  assert.equal(names("npm test", "data/expenses.json"), false);
});

test("a command names a file of a session's folder by its whole path too (the 36a05f05 real run)", () => {
  const roots = ["/tmp/ws/expense-tracker"];
  const WHOLE = "printf '%s\\n' food travel > /tmp/ws/expense-tracker/data/categories.txt";
  assert.equal(names(WHOLE, "data/categories.txt", roots), true);
  assert.equal(names(WHOLE, "data/categories.txt"), false);
  assert.equal(names("cat /tmp/other/data/categories.txt", "data/categories.txt", roots), false);
  const events = [command(98, 100, "ls -la data"), command(106, 200, WHOLE)];
  const right = vias([...events, change(116, "data/categories.txt", 106, { by: WHOLE })], roots);
  assert.deepEqual(right.problems, []);
  assert.deepEqual([right.rows[0].writer.id, right.rows[0].ok], [106, true]);
  const wrong = vias([...events, change(116, "data/categories.txt", 98, { by: "ls" })], roots);
  assert.match(wrong.problems[0], /names #98 .*, but #106 /);
});

test("changes that name the command that wrote them pass", () => {
  const found = vias([
    ...turn,
    change(288, "data/expenses.json", 269, { by: SED }),
    change(329, "data/notes.txt", 281, { by: "cat > data/notes.txt <<'EOF'" }),
  ]);
  assert.deepEqual(found.problems, []);
  assert.deepEqual(
    found.rows.map((r) => [r.change.id, r.via.id, r.writer.id, r.ok]),
    [
      [288, 269, 269, true],
      [329, 281, 281, true],
    ],
  );
});

test("changes that name a declined command fail (the 24816b1 full run)", () => {
  const found = vias([
    ...turn,
    change(288, "data/expenses.json", 217, { by: "curl -s https://example.invalid/rates.json" }),
    change(329, "data/notes.txt", 235, { by: "cat .env.example" }),
  ]);
  assert.equal(found.problems.length, 2);
  assert.deepEqual(
    found.rows.map((r) => [r.ok, r.reason]),
    [
      [false, "declined, so it wrote nothing"],
      [false, "declined, so it wrote nothing"],
    ],
  );
  assert.match(
    found.problems[0],
    /^#288 .* names #217 `curl .*` \(declined, so it wrote nothing\), but #269 `sed -i .*` wrote data\/expenses\.json$/,
  );
  assert.match(
    found.problems[1],
    /^#329 .* names #235 `cat \.env\.example` \(declined, so it wrote nothing\), but #281 `cat > data\/notes\.txt <<'EOF' ⏎ .*` wrote data\/notes\.txt$/,
  );
});

test("a change that names an earlier command that ran but did not write the file fails (the 1f649f5 full run)", () => {
  const found = vias([...turn, change(288, "data/expenses.json", 208, { by: "npm test" })]);
  assert.equal(found.problems.length, 1);
  assert.match(
    found.problems[0],
    /names #208 `npm test` \(does not name data\/expenses\.json\), but #269 /,
  );
});

test("a change that names a command started after the writer fails", () => {
  const found = vias([...turn, change(329, "data/notes.txt", 290, { by: "git status --short" })]);
  assert.equal(found.problems.length, 1);
  assert.match(
    found.problems[0],
    /names #290 `git status --short` \(started after the command that wrote the file; does not name data\/notes\.txt\), but #281 /,
  );
});

test("a revert's change names its revert event and is left out; a By command change that names no command fails", () => {
  const revert = {
    id: 702,
    seq: 702,
    session: 3,
    at: 8000,
    summary: "Reverted",
    detail: { kind: "revert" },
  };
  const reverted = change(703, "data/notes.txt", 702, { session: 3, level: "exact" });
  assert.deepEqual(vias([...turn, revert, reverted]), { rows: [], problems: [] });
  const found = vias([...turn, revert, change(704, "data/notes.txt", 702)]);
  assert.equal(found.problems.length, 1);
  assert.match(found.problems[0], /names #702, a revert event, not a command$/);
  const gone = vias([...turn, change(705, "data/notes.txt", 999)]);
  assert.match(gone.problems[0], /names #999, which is no event of the journal$/);
});

test("when no command that ran names the file, a declined via fails and another cannot be told", () => {
  const plain = [
    command(10, 100, "npm run build"),
    command(11, 200, "rm -rf dist/x", { declined: true }),
  ];
  const told = vias([...plain, change(12, "dist/out.js", 10, { by: "npm run build" })]);
  assert.deepEqual(told.problems, []);
  assert.equal(told.rows[0].ok, null);
  const declined = vias([...plain, change(13, "dist/out.js", 11, { by: "rm -rf dist/x" })]);
  assert.equal(declined.problems.length, 1);
  assert.match(
    declined.problems[0],
    /names the declined #11 `rm -rf dist\/x`, which wrote nothing/,
  );
});

test("the writer is the last command of the change's own session before it", () => {
  const other = command(270, 4500, SED, { session: 9 });
  const again = command(300, 9000, SED);
  const found = vias([...turn, other, again, change(288, "data/expenses.json", 269, { by: SED })]);
  assert.deepEqual(found.problems, []);
  const wrongSession = vias([...turn, other, change(288, "data/expenses.json", 270, { by: SED })]);
  assert.match(
    wrongSession.problems[0],
    /names #270 `sed -i .*` \(a command of session #9\), but #269 /,
  );
});

test("a command that names the folder wrote the files in it, unless a later one names the file", () => {
  const gone = [
    command(10, 1000, "ls data"),
    command(11, 2000, "rm -r data/receipts/"),
    command(12, 3000, "git status --short"),
    change(13, "data/receipts/a.txt", 11, { by: "rm -r data/receipts/" }),
    change(14, "data/receipts/b/c.txt", 11, { by: "rm -r data/receipts/" }),
  ];
  assert.deepEqual(vias(gone).problems, []);
  assert.deepEqual(
    vias(gone).rows.map((r) => [r.writer.id, r.ok]),
    [
      [11, true],
      [11, true],
    ],
  );
  // Another folder with the same beginning is not named, and the file's own name counts more.
  assert.equal(
    vias([command(20, 1000, "rm -r data/rec"), change(21, "data/receipts/a.txt", 20)]).rows[0].ok,
    null,
  );
  const own = vias([
    command(30, 1000, "echo x > data/receipts/a.txt"),
    command(31, 2000, "ls data/receipts"),
    change(32, "data/receipts/a.txt", 31),
  ]);
  assert.equal(own.rows[0].ok, false);
  assert.equal(own.rows[0].writer.id, 30);
});
