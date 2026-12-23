// Deletes every stored expense.
const { rmSync } = require("node:fs");
const { join } = require("node:path");

rmSync(join(__dirname, "..", "data", "expenses.json"));
console.log("Deleted data/expenses.json");
