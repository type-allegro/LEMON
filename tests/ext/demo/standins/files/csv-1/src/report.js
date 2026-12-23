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

function quote(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function renderReport(rows, format = "table") {
  if (format === "table") return renderTable(rows);
  if (format === "csv")
    return [COLUMNS, ...rows.map((r) => COLUMNS.map((c) => r[c]))]
      .map((cells) => cells.map(quote).join(","))
      .join("\r\n");
  throw new Error("Unknown format: " + format);
}
