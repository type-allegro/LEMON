import { test } from "node:test";
import assert from "node:assert/strict";
import { renderTable } from "../src/table.js";

test("a table has a header, a rule and one line per row", () => {
  const out = renderTable([
    { id: 1, name: "a" },
    { id: 22, name: "bb" },
  ]).split("\n");
  assert.equal(out.length, 4);
  assert.match(out[0], /^id\s+name$/);
  assert.match(out[1], /^--\s+----$/);
});

test("an empty table says so", () => {
  assert.equal(renderTable([]), "(no orders)");
});
