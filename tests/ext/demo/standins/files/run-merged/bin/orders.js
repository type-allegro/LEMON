#!/usr/bin/env node
import { inRange } from "../src/filter.js";
import { loadOrders } from "../src/orders.js";
import { toRows, renderReport } from "../src/report.js";
import { toSummary } from "../src/summary.js";
import { renderTable } from "../src/table.js";

const args = process.argv.slice(2);
if (args[0] !== "report" && args[0] !== "summary") {
  console.error(
    "usage: orders report|summary [--data <file>] [--format table|csv] [--since <day>] [--until <day>]",
  );
  process.exit(2);
}
let data = new URL("../data/orders.json", import.meta.url).pathname;
let format = "table";
let since;
let until;
for (let i = 1; i < args.length; i++) {
  if (args[i] === "--data") data = args[++i];
  else if (args[i] === "--format") format = args[++i];
  else if (args[i] === "--since") since = args[++i];
  else if (args[i] === "--until") until = args[++i];
  else {
    console.error("unknown option: " + args[i]);
    process.exit(2);
  }
}
try {
  const orders = inRange(loadOrders(data), since, until);
  if (args[0] === "summary") console.log(renderTable(toSummary(orders)));
  else console.log(renderReport(toRows(orders), format));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
