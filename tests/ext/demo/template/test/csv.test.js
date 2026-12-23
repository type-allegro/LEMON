import { test } from "node:test";
import assert from "node:assert/strict";
import { COLUMNS, toRows, renderReport } from "../src/report.js";
import { loadOrders } from "../src/orders.js";

const ORDERS = loadOrders(new URL("../data/orders.json", import.meta.url).pathname);

// A small RFC 4180 reader, so the tests do not depend on how the writer chooses line endings.
function parseCsv(text) {
  const records = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      records.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    records.push(row);
  }
  return records;
}

test("csv has the header row and one record per order", () => {
  const rows = toRows(ORDERS);
  const records = parseCsv(renderReport(rows, "csv"));
  assert.deepEqual(records[0], COLUMNS);
  assert.equal(records.length, rows.length + 1);
});

test("commas, quotes and line breaks in a field survive a round trip", () => {
  const rows = toRows(ORDERS);
  const records = parseCsv(renderReport(rows, "csv"));
  rows.forEach((r, i) => {
    assert.equal(records[i + 1][2], r.customer);
    assert.equal(records[i + 1][5], r.note);
  });
});

test("an empty report is just the header row", () => {
  assert.deepEqual(parseCsv(renderReport([], "csv")), [COLUMNS]);
});

test("unknown formats are refused with a clear message", () => {
  assert.throws(() => renderReport([], "xml"), /Unknown format: xml/);
});
