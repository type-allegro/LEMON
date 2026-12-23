import { readFileSync } from "node:fs";

export function loadOrders(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}
