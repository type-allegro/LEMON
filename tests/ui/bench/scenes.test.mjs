// The workbench of the timeline at every scene of the reference, in both languages and both themes: no
// error of the page, no text that is cut, covered or hard to read, and every control with a name and a
// focus that can be seen.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { pass, withBench } from "./open.ts";
import { isKnown, QUIET } from "./words.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const SCENES = ["now", "work", "call", "change", "rewind", "danger", "end", "ended", "offline"];
const LOOKS = [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
];
for (const [language, theme] of LOOKS)
  describe(`${language}, ${theme}`, { concurrency: 4 }, () => {
    for (const scene of SCENES)
      test(scene, () =>
        withBench(harness, { scene: `pro-${scene}`, language, theme }, async (_, page) => {
          // The cards stand still before they can be answered.
          await pass(page, 500);
          for (const within of [".tl-bench", ".tl-sbar"]) {
            const found = await measure(page, { within, quiet: QUIET });
            assert.deepEqual(
              found.filter((one) => !isKnown(one, theme)),
              [],
            );
          }
          assert.deepEqual(await measureControls(page, { within: ".tl-bench" }), []);
        }),
      );
  });
