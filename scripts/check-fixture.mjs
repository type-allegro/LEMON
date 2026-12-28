import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const raw = readFileSync(new URL("../samples/frame-lab.json", import.meta.url));
const fixture = JSON.parse(raw.toString("utf8"));
const digest = createHash("sha256").update(raw).digest("hex");

function indexById(items, label) {
  const index = new Map();
  for (const item of items) {
    assert.ok(typeof item.id === "string" && item.id.trim(), `Missing ${label} ID`);
    assert.ok(!index.has(item.id), `Duplicate ${label} ID: ${item.id}`);
    index.set(item.id, item);
  }
  return index;
}

const inputs = indexById(fixture.inputs, "input");
const records = indexById(fixture.records, "record");
for (const record of records.values()) {
  if ("supersedes" in record) {
    assert.ok(records.has(record.supersedes), `${record.id} supersedes an unknown record`);
    assert.notEqual(record.supersedes, record.id, `${record.id} supersedes itself`);
  }
  for (const id of record.inputs ?? []) {
    assert.ok(inputs.has(id), `${record.id} references unknown input ${id}`);
  }
}

assert.equal(records.get("D04")?.supersedes, "A04");
assert.equal(records.get("D04").source, "user_confirmation");
assert.equal(records.get("A04").source, "agent_assumption");
assert.equal(fixture.unchanged.preserved_originals, inputs.size);
assert.equal(fixture.unchanged.preview_preference, "JPG");
assert.equal(fixture.unchanged.preview_provenance, "agent_assumption");

const observation = records.get("E05");
assert.equal(observation?.source, "observed_before");
assert.deepEqual(observation.inputs, ["a3", "b1"]);

function checkScenario(name, { key, photos, collisions, passed, shots }) {
  const scenario = fixture[name];
  const { groups } = scenario;
  for (const group of groups) {
    assert.ok(Array.isArray(group) && group.length > 0, `${name} contains an invalid group`);
  }
  assert.deepEqual(groups.flat().sort(), [...inputs.keys()].sort(), `${name} input partition`);
  assert.deepEqual(scenario.key, key);
  assert.equal(scenario.photos, groups.length);
  assert.equal(scenario.photos, photos);
  assert.equal(scenario.collisions, collisions);
  assert.equal(scenario.passed.length, fixture.tests_in_order.length);
  assert.deepEqual(scenario.passed, passed);
  const affected = groups.filter((group) => group.some((id) => observation.inputs.includes(id)));
  assert.equal(affected.length, shots, `${name} shot count for E05`);
}

checkScenario("before", {
  key: ["stem"],
  photos: 3,
  collisions: 1,
  passed: [true, false, true, true],
  shots: observation.observed_shots,
});
checkScenario("after", {
  key: ["card", "stem"],
  photos: 4,
  collisions: 0,
  passed: [true, true, true, true],
  shots: observation.expected_shots,
});

assert.equal(digest, "72e65c497b9736088adc56c647844cf850d296483d691158f6f4d56d4fd05421");
console.log(`frame-lab OK: ${inputs.size} inputs, ${records.size} records, SHA-256 ${digest}`);
