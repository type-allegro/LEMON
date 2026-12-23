import { test } from "node:test";
import assert from "node:assert/strict";
import { toSummary } from "../src/summary.js";

test("the summary adds the orders of each customer", () => {
  const rows = toSummary([
    { customer: "A", amountCents: 1250 },
    { customer: "B", amountCents: 100 },
    { customer: "A", amountCents: 250 },
  ]);
  assert.deepEqual(rows, [
    { customer: "A", orders: 2, amount: "15.00" },
    { customer: "B", orders: 1, amount: "1.00" },
  ]);
});
