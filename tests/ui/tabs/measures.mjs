// Every picture of the two tabs in one language and both themes: without an error of the page, and
// without a text that is cut, covered, too pale or over another one. Each language is a file of its
// own (measures-en.test.mjs, measures-ko.test.mjs), so that neither takes long.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { openTab, settled } from "./open.ts";
import { PICTURES } from "./scenes.ts";

export function measures(language) {
  let harness;
  before(async () => (harness = await openHarness()));
  after(() => harness.close());

  describe("nothing is cut and everything can be read", { concurrency: 4 }, () => {
    for (const [name, { act, ...options }] of Object.entries(PICTURES))
      for (const theme of ["dark", "light"])
        test(`${name}, ${theme}`, async () => {
          const view = await openTab(harness, { ...options, language, theme });
          try {
            await act?.(view);
            await settled(view);
            // What is off is pale on purpose.
            const how = { quiet: ":disabled", lab: harness.browser };
            const toast = view.page.locator(".tl-toast");
            // It stands over the rest for a moment, so each is measured by itself.
            if (await toast.isVisible()) {
              assert.deepEqual(await measure(view.page, { ...how, within: ".tl-toast" }), []);
              await toast.evaluateAll((all) => all.forEach((one) => (one.style.display = "none")));
            }
            assert.deepEqual(await measure(view.page, { ...how, within: ".tl-view" }), []);
            // The words of a button can be in the window while its edge is not.
            const out = await view.page.locator(".tl-view button").evaluateAll((all) =>
              all.flatMap((one) => {
                const { left, right } = one.getBoundingClientRect();
                return left < 0 || right > innerWidth ? [one.textContent] : [];
              }),
            );
            assert.deepEqual(out, []);
            assert.deepEqual(view.problems, []);
          } finally {
            await view.close();
          }
        });
  });

  describe("every control has a name and a focus that can be seen", { concurrency: 4 }, () => {
    for (const name of ["pro-changes", "pro-changes-narrow", "pro-rules", "pro-rules-narrow"])
      test(name, async () => {
        const { act, ...options } = PICTURES[name];
        const view = await openTab(harness, { ...options, language });
        try {
          await act?.(view);
          await settled(view);
          const where = { within: ".tl-view", lab: harness.browser };
          assert.deepEqual(await measureControls(view.page, where), []);
        } finally {
          await view.close();
        }
      });
  });
}
