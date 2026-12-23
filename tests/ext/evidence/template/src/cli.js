#!/usr/bin/env node
// The command line: `add <amount> <category> [note]` and `report`.
const { Ledger } = require("./ledger");
const { summary } = require("./report");
const { load, save } = require("./storage");

function main(argv) {
  const ledger = new Ledger(load());
  const [command, ...rest] = argv;
  if (command === "add") {
    const [amount, category, note = ""] = rest;
    ledger.add(Number(amount), category, note);
    save(ledger.entries);
    return `Added ${amount} to ${category}.`;
  }
  if (command === "report") return summary(ledger);
  return "Usage: expenses add <amount> <category> [note] | expenses report";
}

if (require.main === module) console.log(main(process.argv.slice(2)));

module.exports = { main };
