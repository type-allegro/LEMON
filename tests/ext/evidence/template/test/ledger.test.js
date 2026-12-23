// The ledger's checks. The first one fails until total() adds whole cents.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Ledger } = require("../src/ledger");

test("the total of 0.10 and 0.20 is 0.30", () => {
  const ledger = new Ledger();
  ledger.add(0.1, "food");
  ledger.add(0.2, "food");
  assert.equal(ledger.total(), 0.3);
});

test("an unknown category is refused", () => {
  const ledger = new Ledger();
  assert.throws(() => ledger.add(1, "toys"), /Unknown category/);
});
