import assert from "node:assert/strict";
import { test } from "node:test";
import { loadBetween, watchLoad } from "./load.mjs";

const samples = [
  { at: 2000, busy: 10 },
  { at: 4000, busy: 30 },
  { at: 6000, busy: 80 },
  { at: 8000, busy: 20 },
];

test("a span has the mean and the highest of the samples that cover it", () => {
  assert.deepEqual(loadBetween(samples, 2500, 5500), { mean: 55, highest: 80 });
  assert.deepEqual(loadBetween(samples, 0, 9000), { mean: 35, highest: 80 });
});

test("a span shorter than the time between two samples has the one around it", () => {
  assert.deepEqual(loadBetween(samples, 4400, 4600), { mean: 80, highest: 80 });
  assert.equal(loadBetween(samples, 20_000, 21_000), null);
  assert.equal(loadBetween([], 0, 9000), null);
});

test("the load of this computer is sampled in percent until it is stopped", async () => {
  const load = watchLoad(50);
  while (load.samples.length < 2) await new Promise((done) => setTimeout(done, 20));
  load.stop();
  for (const { busy } of load.samples) assert.ok(busy >= 0 && busy <= 100, String(busy));
  assert.ok(load.processors > 0);
});
