// prettier-ignore
const { appendFileSync, mkdirSync, readFileSync } = require('node:fs');
// prettier-ignore
const { homedir } = require('node:os');
// prettier-ignore
const { join } = require('node:path');
// prettier-ignore
const { validateExpense } = require('../core/expense');

// Synthetic: records in one file of a folder.
const folder = join(homedir(), "synthetic-expenses");

function saveExpense(expense) {
  mkdirSync(folder, { recursive: true });
  appendFileSync(join(folder, "records"), JSON.stringify(expense) + "\n");
}

function listExpenses() {
  const text = readFileSync(join(folder, "records"), "utf8");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => validateExpense(JSON.parse(line)));
}

module.exports = { saveExpense, listExpenses };
