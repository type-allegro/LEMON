const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { createExpense } = require("../core/expense");

const FILE = join(__dirname, "..", "data", "expenses.json");

function listExpenses() {
  return JSON.parse(readFileSync(FILE, "utf8"));
}

function saveExpense(amount, category, date) {
  const all = [...listExpenses(), createExpense(amount, category, date)];
  writeFileSync(FILE, JSON.stringify(all, null, 2) + "\n");
}

module.exports = { listExpenses, saveExpense };
