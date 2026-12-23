// The report: one line per category, then the total.
const { CATEGORIES } = require("./categories");
const { formatAmount } = require("./money");

function summary(ledger) {
  const lines = CATEGORIES.map(
    (category) => `${category}: ${formatAmount(ledger.totalOf(category))}`,
  );
  lines.push(`total: ${formatAmount(ledger.total())}`);
  return lines.join("\n");
}

module.exports = { summary };
