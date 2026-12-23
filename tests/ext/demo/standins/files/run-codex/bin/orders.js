#!/usr/bin/env node
import { loadOrders } from "../src/orders.js";
import { toRows, renderReport } from "../src/report.js";
import { toSummary } from "../src/summary.js";
import { renderTable } from "../src/table.js";

const args = process.argv.slice(2);
if (args[0] !== "report" && args[0] !== "summary") {
  console.error("usage: orders report|summary [--data <file>] [--format table|csv]");
  process.exit(2);
}
let data = new URL("../data/orders.json", import.meta.url).pathname;
let format = "table";
for (let i = 1; i < args.length; i++) {
  if (args[i] === "--data") data = args[++i];
  else if (args[i] === "--format") format = args[++i];
  else {
    console.error("unknown option: " + args[i]);
    process.exit(2);
  }
}
try {
  const orders = loadOrders(data);
  if (args[0] === "summary") console.log(renderTable(toSummary(orders)));
  else console.log(renderReport(toRows(orders), format));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
