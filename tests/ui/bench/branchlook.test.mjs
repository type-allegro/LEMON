// The part of an earlier moment with `New branch from here` in every state, measured: contrast, small
// letters, text that is cut or covered, and a name and a visible focus for every control. Each state in
// both languages and themes in the narrowest window, and in both languages at 1440 px.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { openBranched, PART } from "./branched.ts";
import { QUIET } from "./words.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const STATES = ["ready", "waits", "made", "long", "refused", "away"];
const LOOKS = {
  bench: [
    ["en", "light"],
    ["ko", "dark"],
  ],
  wide: [
    ["en", "dark"],
    ["ko", "light"],
  ],
  narrow: [
    ["en", "light"],
    ["en", "dark"],
    ["ko", "light"],
    ["ko", "dark"],
  ],
};

for (const [place, looks] of Object.entries(LOOKS))
  describe(place, { concurrency: 4 }, () => {
    for (const [language, theme] of looks)
      for (const state of STATES)
        test(`${state}: ${language}, ${theme}`, async () => {
          const view = await openBranched(harness, state, { place, language, theme });
          try {
            assert.deepEqual(await measure(view.page, { within: PART, quiet: QUIET }), []);
            assert.deepEqual(await measureControls(view.page, { within: PART }), []);
            assert.deepEqual(view.problems, []);
          } finally {
            await view.close();
          }
        });
  });
