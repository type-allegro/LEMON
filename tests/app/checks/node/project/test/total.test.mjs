import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { monthOf, total } from "../src/total.mjs";

test("adds the amounts", () => {
  assert.equal(total([2, 3]), 5);
});

describe("months", () => {
  it("keeps the month of a date", () => {
    assert.equal(monthOf("2025-12-25"), "2025-12");
  });
  it("reads a short date", () => {
    assert.equal(monthOf("25-12"), "2025-12");
  });
});
