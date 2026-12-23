// prettier-ignore
const { createExpense, formatExpense } = require('../core/expense');
// prettier-ignore
const { monthlySummary } = require('../report/monthly');
// prettier-ignore
const { saveExpense, listExpenses } = require('../storage/expenses');

// Synthetic: the command line of the fixture.
function runAdd(args) {
  const item = createExpense(args[0], args[1]);
  saveExpense(item);
  return formatExpense(item);
}

function runList() {
  return listExpenses().map(formatExpense);
}

function runSummary(month) {
  return monthlySummary(listExpenses(), month);
}

function main(argv) {
  const [command, ...rest] = argv;
  if (command === "add") return runAdd(rest);
  if (command === "list") return runList();
  return runSummary(rest[0]);
}

main(process.argv.slice(2));
