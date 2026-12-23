// The money helpers' checks.
const test = require("node:test");
const assert = require("node:assert/strict");
const { formatAmount } = require("../src/money");

test("amounts show two decimals", () => {
  assert.equal(formatAmount(12.5), "12.50");
  assert.equal(formatAmount(0.1 + 0.2), "0.30");
});
