import { renderTable } from "./table.js";

export const COLUMNS = ["id", "date", "customer", "items", "amount", "note"];

export function toRows(orders) {
  return orders.map((o) => ({
    id: o.id,
    date: o.date,
    customer: o.customer,
    items: o.items,
    amount: (o.amountCents / 100).toFixed(2),
    note: o.note ?? "",
  }));
}

export function renderReport(rows, format = "table") {
  if (format === "table") return renderTable(rows);
  throw new Error("Unknown format: " + format);
}
