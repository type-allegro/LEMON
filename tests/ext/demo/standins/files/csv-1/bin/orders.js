#!/usr/bin/env node
import { loadOrders } from "../src/orders.js";
import { toRows, renderReport } from "../src/report.js";

const args = process.argv.slice(2);
if (args[0] !== "report") {
  console.error("usage: orders report [--data <file>] [--format table|csv]");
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
  console.log(renderReport(toRows(loadOrders(data)), format));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
