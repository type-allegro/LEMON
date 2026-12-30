// The pages of an approval in part, of its rest and of a folder in the way, measured in every state in the
// narrowest window and in a wide one: in both languages and both themes. Contrast, letters that are cut or
// covered, names and the focus.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { SCREENS } from "./open.ts";
import { openState, SIZES, STATES } from "./rest.states.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** What is dimmed on purpose: what is left out or was discarded, and a button that is off. */
const QUIET = ":disabled, .cv-apply-off, .tl-apply-off";
const LOOKS = [
  ["narrow", "en", "light"],
  ["narrow", "ko", "dark"],
  ["wide", "en", "dark"],
  ["wide", "ko", "light"],
];
for (const [name, screen] of Object.entries(SCREENS))
  for (const [size, language, theme] of LOOKS)
    describe(`the ${name}, ${size}, ${language}, ${theme}`, { concurrency: 3 }, () => {
      for (const state of Object.keys(STATES))
        test(state, async () => {
          const view = await openState(harness, screen, state, {
            ...{ size: SIZES[size], language, theme },
          });
          const { page } = view;
          try {
            assert.deepEqual(await measure(page, { within: screen.view, quiet: QUIET }), []);
            assert.deepEqual(await measureControls(page, { within: screen.view }), []);
            const wide = await page
              .locator(screen.view)
              .evaluate((one) => one.scrollWidth - one.clientWidth);
            assert.equal(wide, 0, "nothing is wider than the window");
            assert.deepEqual(view.problems, []);
          } finally {
            await view.close();
          }
        });
    });
