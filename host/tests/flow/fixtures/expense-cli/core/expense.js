// Synthetic: the expense record of the fixture.
function validateExpense(expense) {
  if (!expense.category) throw new Error("synthetic: no category");
  return expense;
}

function createExpense(amount, category) {
  return validateExpense({ amountCents: Number(amount) * 100, category });
}

function formatAmount(amountCents) {
  return String(amountCents);
}

function formatExpense(expense) {
  return formatAmount(expense.amountCents) + " " + expense.category;
}

module.exports = { createExpense, validateExpense, formatAmount, formatExpense };
