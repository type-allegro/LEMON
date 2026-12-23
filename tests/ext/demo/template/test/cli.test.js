import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const BIN = new URL("../bin/orders.js", import.meta.url).pathname;
const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8" });

test("report prints a table by default", () => {
  const r = run("report");
  assert.equal(r.status, 0);
  assert.match(r.stdout.split("\n")[0], /^id\s+date\s+customer/);
});

test("report --format csv prints CSV", () => {
  const r = run("report", "--format", "csv");
  assert.equal(r.status, 0);
  assert.match(r.stdout.split(/\r?\n/)[0], /^id,date,customer,items,amount,note$/);
});

test("an unknown format exits with 2 and says so", () => {
  const r = run("report", "--format", "xml");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Unknown format: xml/);
});
