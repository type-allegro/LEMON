import { test } from "node:test";
import assert from "node:assert/strict";
import { toRows, renderReport } from "../src/report.js";

test("amounts are shown with two decimals", () => {
  const [row] = toRows([{ id: 1, date: "2026-01-01", customer: "A", items: 1, amountCents: 1250 }]);
  assert.equal(row.amount, "12.50");
  assert.equal(row.note, "");
});

test("the default report is a table", () => {
  const out = renderReport(
    toRows([{ id: 1, date: "2026-01-01", customer: "A", items: 1, amountCents: 5 }]),
  );
  assert.match(out.split("\n")[0], /^id\s+date\s+customer/);
});
