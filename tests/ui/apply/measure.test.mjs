// Both views of applying measured in every state (docs/desktop.md section 15.3): in both languages and
// both themes. Contrast, letters that are cut or covered, names and the focus.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { STATES } from "./states.ts";
import { SCREENS, withApply } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** What is dimmed on purpose: what is left out, and a button that is off. */
const QUIET = ":disabled, .cv-apply-off, .tl-apply-off";

const LOOKS = [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
];
for (const [name, screen] of Object.entries(SCREENS))
  for (const [language, theme] of LOOKS)
    describe(`the ${name}, ${language}, ${theme}`, { concurrency: 2 }, () => {
      for (const [state, { before: come, ...options }] of Object.entries(STATES))
        test(state, () =>
          withApply(harness, screen, { ...options, language, theme }, async (view, page) => {
            await come?.(view, screen);
            assert.deepEqual(await measure(page, { within: screen.view, quiet: QUIET }), []);
            assert.deepEqual(await measureControls(page, { within: screen.view }), []);
          }),
        );
    });
