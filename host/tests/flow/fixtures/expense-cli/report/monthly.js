// prettier-ignore
const { formatAmount } = require('../core/expense');

// Synthetic: one line per record of the month.
function monthlySummary(expenses, month) {
  const lines = expenses.filter((e) => e.month === month).map((e) => formatAmount(e.amountCents));
  return lines.join("\n");
}

module.exports = { monthlySummary };
