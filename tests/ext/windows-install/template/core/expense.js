const { formatAmount } = require("./money");

function createExpense(amount, category, date) {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("An amount must be positive");
  if (!category) throw new Error("An expense needs a category");
  return { amount, category, date };
}

function formatExpense(expense) {
  return `${expense.date}  ${formatAmount(expense.amount)}  ${expense.category}`;
}

module.exports = { createExpense, formatExpense };
