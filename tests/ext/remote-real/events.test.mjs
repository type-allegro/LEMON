// node --test tests/ext/remote-real/events.test.mjs
// The comparison itself must fail on what it is there to find.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const { compare, extract, parse, reading } = createRequire(import.meta.url)("./driver/events.cjs");
const event = (id, seq = id) => ({ id, seq, at: seq, kind: "edit", session: 1 });
const desktop = reading([event(1), event(3, 3), event(2, 4)]);

test("the same events in order are the same, also when one came again filled in", () => {
  assert.equal(compare(desktop, reading([event(1), event(3), event(2, 4)])).same, true);
  const updated = reading([event(1), event(2), event(3), event(2, 4)]);
  assert.equal(updated.updates, 1);
  assert.equal(updated.twice, 0);
  assert.equal(compare(desktop, updated).same, true);
});

test("a missing, a doubled, an unknown, an old and a late event are each found", () => {
  assert.deepEqual(compare(desktop, reading([event(1), event(2, 4)])).missing, [3]);
  const doubled = reading([event(1), event(3), event(3), event(2, 4)]);
  assert.equal(doubled.twice, 1);
  assert.equal(compare(desktop, doubled).same, false);
  assert.deepEqual(
    compare(desktop, reading([event(1), event(3), event(2, 4), event(9)])).unknown,
    [9],
  );
  assert.deepEqual(compare(desktop, reading([event(1), event(2), event(3)])).older, [2]);
  const late = reading([event(3), event(1), event(2, 4)]);
  assert.equal(late.disorder, 1);
  assert.equal(compare(desktop, late).same, false);
});

test("the lines of lemon events --json are read as they are printed", () => {
  const line = JSON.stringify({ ...event(7), summary: "x", detail: { kind: "edit" } });
  assert.deepEqual(parse(line + "\n\n"), [event(7)]);
});

test("the extract has what a session did in the journal's words, and counts what it does not list", () => {
  const said = (id, session, kind, summary, code) =>
    JSON.stringify({
      ...event(id),
      session,
      kind,
      summary,
      summaryCode: code ? { code, args: {}, text: summary } : null,
      detail: { kind },
    });
  const text = [
    said(1, 1, "prompt", "Mark two steps"),
    said(2, 1, "approval", "Approved: Run node tools/mark.js approved", "approval.event.approved"),
    said(3, 1, "command", "node tools/mark.js approved"),
    said(4, 2, "prompt", "Another session"),
    said(5, 1, "approval", "Allowed by rule: **", "approval.event.rule"),
    said(6, 1, "edit", "notes/note-01.md +1 -0"),
    said(7, 1, "edit", "notes/note-02.md +1 -0"),
    said(8, 1, "approval", "Allowed by rule: LEMON notes", "approval.event.lemonNotes"),
    said(9, 1, "usage", "12 tokens"),
  ].join("\n");
  const { rows, counted } = extract(text + "\n", [1]);
  assert.deepEqual(
    rows.map((row) => row.id),
    [1, 2, 3],
  );
  assert.equal(rows[1].summary, "Approved: Run node tools/mark.js approved");
  assert.deepEqual(counted, { 1: { "approval by rule": 2, edit: 2, usage: 1 } });
});
