const { formatAmount } = require("../core/money");

function monthlySummary(expenses, month) {
  const total = expenses
    .filter((expense) => expense.date.startsWith(month))
    .reduce((sum, expense) => sum + expense.amount, 0);
  return `${month}: ${formatAmount(total)}`;
}

module.exports = { monthlySummary };
