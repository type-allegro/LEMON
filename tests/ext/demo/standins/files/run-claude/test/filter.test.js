import { test } from "node:test";
import assert from "node:assert/strict";
import { inRange } from "../src/filter.js";

const ORDERS = [{ date: "2026-03-02" }, { date: "2026-03-05" }, { date: "2026-03-09" }];

test("since and until keep both ends", () => {
  assert.deepEqual(inRange(ORDERS, "2026-03-05", "2026-03-09"), ORDERS.slice(1));
  assert.deepEqual(inRange(ORDERS), ORDERS);
});

test("a wrong date is refused", () => {
  assert.throws(() => inRange(ORDERS, "tomorrow"), /Not a date: tomorrow/);
});
