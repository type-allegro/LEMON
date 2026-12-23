const test = require("node:test");
const assert = require("node:assert/strict");
const { formatAmount } = require("../core/money");

test("an amount has two decimals", () => {
  assert.equal(formatAmount(12.5), "12.50");
});
