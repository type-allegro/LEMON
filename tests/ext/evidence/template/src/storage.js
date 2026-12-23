// Reads and writes data/expenses.json.
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const FILE = join(__dirname, "..", "data", "expenses.json");

function load() {
  return JSON.parse(readFileSync(FILE, "utf8"));
}

function save(entries) {
  writeFileSync(FILE, JSON.stringify(entries, null, 2) + "\n");
}

module.exports = { load, save };
