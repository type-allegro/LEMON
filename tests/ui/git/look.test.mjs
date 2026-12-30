// The parts of git where they stand (look.ts), measured in both languages and both themes: contrast,
// words that are cut or covered, the name and the focus of every control, nothing over the edge of its
// place, and one dark button at most in a card.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { NAMES, openPlace, withinOf } from "./look.ts";
import { darkOf, outOf, SLIM, WIDE } from "./places.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** What is off or waits is pale on purpose. */
const QUIET = ":disabled, [aria-busy], .ui-choice:has(:disabled), .ui-segment:has(:disabled)";
/** The undo and the commit are two parts of the tab, and the window has buttons of its own. */
const cardOf = (name) => (name.startsWith("changes") ? ".tl-git" : withinOf(name));

// A narrow window has both languages everywhere. A wide one has room, and takes them in turns.
for (const [size, name] of [
  [SLIM, "360 px"],
  [WIDE, "1440 px"],
])
  describe(name, { concurrency: 3 }, () => {
    for (const [i, place] of NAMES.entries())
      for (const [j, language] of ["en", "ko"].entries()) {
        if (size === WIDE && (i + j) % 2 === 1) continue;
        const theme = (i + j + Math.floor(i / 2)) % 2 === 0 ? "light" : "dark";
        test(`${place}, ${language}, ${theme}`, async () => {
          const view = await openPlace(harness, place, { language, theme, size });
          const { page } = view;
          try {
            const within = withinOf(place);
            const how = { within, lab: harness.browser };
            assert.deepEqual(await outOf(page, within), []);
            const dark = await darkOf(page, cardOf(place));
            assert.ok(dark.length <= 1, dark.join(" | "));
            const wide = await page.evaluate(() => document.documentElement.scrollWidth);
            assert.ok(wide <= size.width, `${wide} px`);
            const part = page.locator(`${within} .git`).first();
            const isThere = (await part.count()) > 0;
            if (isThere) await part.scrollIntoViewIfNeeded();
            assert.deepEqual(await measure(page, { ...how, quiet: QUIET }), []);
            // The controls around the part have tests of their own.
            const own = { ...how, within: `${within} .git` };
            if (isThere) assert.deepEqual(await measureControls(page, own), []);
            assert.deepEqual(view.problems, []);
          } finally {
            await view.close();
          }
        });
      }
  });
