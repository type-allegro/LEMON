#!/usr/bin/env node
import { loadOrders } from "../src/orders.js";
import { toRows, renderReport } from "../src/report.js";

const args = process.argv.slice(2);
if (args[0] !== "report") {
  console.error("usage: orders report [--data <file>]");
  process.exit(2);
}
let data = new URL("../data/orders.json", import.meta.url).pathname;
for (let i = 1; i < args.length; i++) {
  if (args[i] === "--data") data = args[++i];
  else {
    console.error("unknown option: " + args[i]);
    process.exit(2);
  }
}
console.log(renderReport(toRows(loadOrders(data))));
