const test = require("node:test");
const assert = require("node:assert/strict");
const { monthlySummary } = require("../report/monthly");

test("the summary adds the expenses of one month", () => {
  const expenses = [
    { amount: 1.5, category: "food", date: "2026-11-04" },
    { amount: 2, category: "home", date: "2026-12-01" },
  ];
  assert.equal(monthlySummary(expenses, "2026-11"), "2026-11: 1.50");
});
