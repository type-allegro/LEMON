#!/usr/bin/env node
const { formatExpense } = require("../core/expense");
const { monthlySummary } = require("../report/monthly");
const { listExpenses, saveExpense } = require("../storage/expenses");

function main(argv) {
  const [command, ...rest] = argv;
  if (command === "add") {
    const [amount, category, date] = rest;
    saveExpense(Number(amount), category, date);
    return `Added ${amount} to ${category}.`;
  }
  if (command === "list") return listExpenses().map(formatExpense).join("\n");
  if (command === "summary") return monthlySummary(listExpenses(), rest[0]);
  return "Usage: add <amount> <category> <date> | list | summary <month>";
}

if (require.main === module) console.log(main(process.argv.slice(2)));

module.exports = { main };
