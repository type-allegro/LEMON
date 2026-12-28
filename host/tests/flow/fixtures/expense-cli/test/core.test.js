// prettier-ignore
const test = require('node:test');
// prettier-ignore
const assert = require('node:assert/strict');
// prettier-ignore
const { createExpense, formatExpense } = require('../core/expense');

// Synthetic: one record round trip.
test("synthetic record", () => {
  const expense = createExpense("7", "food");
  assert.equal(formatExpense(expense), "700 food");
});
