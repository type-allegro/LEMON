# Expense tracker

A small synthetic command-line expense tracker. It keeps expenses in `data/expenses.json` and prints
totals per category.

- `node src/cli.js add 4.50 food "Lunch"` adds an expense.
- `node src/cli.js report` prints the totals.
- `npm test` runs the tests in `test/`. One of them fails: the total of 0.10 and 0.20 is not 0.30.
