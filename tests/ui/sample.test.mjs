// The sample says the same as the drafts: the percentage each of them shows comes out of the plan.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addressOf, draftQuery, drafts, sampleOf } from "./sample.ts";

const shown = (address, language = "en") => {
  const sample = sampleOf(addressOf(address), language);
  return { sample, plan: sample.plans[sample.settings.project ?? ""] };
};

test("the plan has the percentage of each draft", () => {
  const expected = {
    "lite:run": 47,
    "lite:plan": 0,
    "lite:ask": 54,
    "lite:pick": 54,
    "lite:small": 54,
    "lite:apply": 62,
    "lite:grow": 75,
    "lite:done": 100,
    "lite:far": 45,
    // By its tasks: nine points, of which the running ones have 5.9 of 9 and two are done.
    "pro:ask": 77,
  };
  for (const [address, value] of Object.entries(expected))
    assert.equal(shown(address).plan.percent.value, value, address);
  assert.deepEqual(shown("lite:grow").plan.percent.was.value, 79);
  assert.equal(shown("lite:free").plan, null);
  assert.equal(shown("lite:start").plan, undefined);
});

test("every step points at steps and features that exist, in both languages", () => {
  for (const moment of Object.keys(drafts.M))
    for (const language of ["en", "ko"]) {
      const { plan } = shown(`lite:at:${moment}`, language);
      const ids = new Set(plan.steps.map((step) => step.id));
      const features = new Set(plan.features.map((feature) => feature.id));
      for (const step of plan.steps) {
        assert.ok(features.has(step.feature), step.id);
        assert.ok(step.name.length > 0);
        for (const before of step.after) assert.ok(ids.has(before), `${step.id} after ${before}`);
      }
    }
});

test("the languages differ in their texts and in nothing else", () => {
  const texts = new Set(["name", "title", "text", "now", "reason", "answer", "says", "keeps"]);
  const bare = (value) =>
    Array.isArray(value)
      ? value.map(bare)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([key, inner]) => [
              key,
              texts.has(key) && inner !== null && typeof inner !== "object" ? "" : bare(inner),
            ]),
          )
        : value;
  for (const address of ["lite:ask", "lite:plan", "lite:apply", "lite:grow", "pro:ask"]) {
    const [en, ko] = ["en", "ko"].map((language) => sampleOf(addressOf(address), language));
    assert.notDeepEqual(en, ko);
    const keeps = (sample) => {
      for (const { detail } of sample.state.requests) if (detail.keeps) detail.keeps = [];
      return bare(sample);
    };
    assert.deepEqual(keeps(en), keeps(ko), address);
  }
});

test("the requests are those of the drafts", () => {
  const requests = (address) => shown(address).sample.state.requests.map(({ id }) => id);
  const both = ["r-install", "run-csv:src/io/csv.mjs"];
  assert.deepEqual(requests("lite:ask"), both);
  assert.deepEqual(requests("lite:plan"), ["r-plan"]);
  assert.deepEqual(requests("lite:apply"), ["r-apply"]);
  assert.deepEqual(requests("lite:run"), []);
  assert.deepEqual(requests("pro:ask"), both);
  const [change] = shown("lite:apply").sample.state.requests[0].detail.files;
  assert.deepEqual(change, {
    path: "src/io/csv.mjs",
    added: 2,
    removed: 1,
    reason: "Reads the day first, as the bank's sample file does.",
  });
});

test("every moment of the drafts tells who finished what, and who waits", () => {
  const ownersOf = (plan) =>
    ["b1", "b2"].map((id) => plan.steps.find((step) => step.id === id).owners.join());
  for (const address of ["lite:projects", "lite:terminal", "lite:stopped", "lite:ask", "lite:grow"])
    assert.deepEqual(ownersOf(shown(address).plan), ["codex/csv", "claude-code/csv"], address);
  const waiting = (address) =>
    shown(address).sample.state.requests.map(({ project, step }) => `${project} ${step}`);
  assert.deepEqual(waiting("lite:at:871"), ["w-expense-cli ax", "w-expense-cli b3"]);
  assert.deepEqual(waiting("lite:at:873"), ["w-expense-cli b4"]);
  assert.deepEqual(waiting("lite:ended"), []);
  assert.equal(shown("lite:ended:narrow").plan.percent.value, 54);
  assert.equal(waiting("lite:ended:narrow").length, 2);
});

test("the menu of the projects has the four of the draft, two of them with one name", () => {
  const { projects, requests } = shown("lite:projects").sample.state;
  assert.deepEqual(
    projects.map(({ name, above, waiting }) => [name, above, waiting]),
    [
      ["expense-cli", null, 2],
      ["shop-web", null, 1],
      ["notes-api", null, 0],
      ["expense-cli", "work/2025", 0],
    ],
  );
  // The number in the menu is that of the requests which are there.
  for (const { id, waiting } of projects)
    assert.equal(requests.filter(({ project }) => project === id).length, waiting, id);
});

test("an address becomes the query of its draft", () => {
  assert.equal(
    draftQuery(addressOf("lite:at:850"), "ko", "dark"),
    "?mode=lite&view=at&lang=ko&theme=dark&m=850",
  );
  assert.equal(
    draftQuery(addressOf("setup:agents:pro:mixed"), "en", "dark"),
    "?mode=setup&view=agents&lang=en&pick=pro&state=mixed",
  );
  assert.throws(() => addressOf("nothing"));
});
