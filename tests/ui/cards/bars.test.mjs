// The cards with the scroll bars that the window of the app draws, and the browser of the other tests does
// not (docs/desktop.md section 15.3): nothing of a card lies under one.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure } from "../measure.ts";
import { STILL } from "./open.ts";
import { openCards } from "./page.ts";
import { openOf, SCREENS, STATES } from "./table.ts";

let harness;
before(async () => (harness = await openHarness({ bars: true })));
after(() => harness.close());

const size = { width: 1440, height: 900 };
const LONG_ONES = ["allow", "edit", "plan-text", "questions-last"];
describe("with scroll bars", { concurrency: 3 }, () => {
  for (const state of STATES.filter(({ name }) => LONG_ONES.includes(name)))
    for (const screen of SCREENS)
      for (const language of ["en", "ko"])
        for (const zoom of [1, 2])
          test(`nothing of a card is cut: ${state.name} (${screen}, ${language}, ${zoom * 100} %)`, async () => {
            const view = await openCards(harness, {
              ...openOf(state, screen),
              language,
              size,
              zoom,
            });
            try {
              await state.before?.(view);
              await view.page.waitForTimeout(STILL);
              assert.deepEqual(await measure(view.page, { within: ".cd" }), []);
              assert.deepEqual(view.problems, []);
            } finally {
              await view.close();
            }
          });
});
