// Every kind of card in every state measured (docs/desktop.md section 15.3): on the three screens, in
// both languages and both themes. Contrast, letters that are cut or covered, names and the focus.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { STILL } from "./open.ts";
import { openCards } from "./page.ts";
import { openOf, SCREENS, STATES } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const LOOKS = [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
];
for (const [language, theme] of LOOKS)
  describe(`${language}, ${theme}`, { concurrency: 3 }, () => {
    for (const state of STATES)
      for (const screen of SCREENS)
        test(`${state.name} (${screen})`, async () => {
          const view = await openCards(harness, { ...openOf(state, screen), language, theme });
          try {
            await state.before?.(view);
            await view.page.waitForTimeout(STILL);
            const within = ".page-side";
            // A button that is off is dimmed on purpose, as the reference has it.
            assert.deepEqual(await measure(view.page, { within, quiet: ":disabled" }), []);
            assert.deepEqual(await measureControls(view.page, { within }), []);
            assert.deepEqual(view.problems, []);
          } finally {
            await view.close();
          }
        });
  });
