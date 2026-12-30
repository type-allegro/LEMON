// The parts for the folder of a paired computer where they stand (look.ts), measured in both languages and
// both themes: contrast, words that are cut or covered, the name and the focus of every control, and
// nothing over the edge of its place.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SLIM, WIDE } from "../git/places.ts";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { FAR, NAMES, openPlace, withinOf } from "./look.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** What is off or waits is pale on purpose, and so is what was read before its computer went away. */
const QUIET = ":disabled, [aria-busy], .where[data-away] *, .where[data-away]";

for (const [size, name] of [
  [SLIM, "360 px"],
  [WIDE, "1440 px"],
])
  describe(name, { concurrency: 3 }, () => {
    for (const [i, place] of NAMES.entries())
      for (const [j, language] of ["en", "ko"].entries()) {
        // A narrow window has both languages everywhere. A wide one has room, and takes them in turns.
        if (size === WIDE && (i + j) % 2 === 1) continue;
        const theme = (i + j + Math.floor(i / 2)) % 2 === 0 ? "light" : "dark";
        test(`${place}, ${language}, ${theme}`, async () => {
          const view = await openPlace(harness, place, { language, theme, size });
          const { page } = view;
          try {
            const within = withinOf(place);
            const wide = await page.evaluate(() => document.documentElement.scrollWidth);
            assert.ok(wide <= size.width, `${wide} px`);
            const parts = page.locator(`${within} ${FAR}`);
            assert.equal((await parts.count()) > 0, place !== "changes-nothing");
            const over = await parts.evaluateAll((all) =>
              all.flatMap((part) => {
                const { left, right } = part.getBoundingClientRect();
                return [...part.querySelectorAll("*")]
                  .filter((one) => {
                    const box = one.getBoundingClientRect();
                    return box.width > 0 && (box.left < left - 3 || box.right > right + 3);
                  })
                  .filter((one) => !one.parentElement?.closest("[data-tip-cut]"))
                  .map((one) => one.className || one.nodeName);
              }),
            );
            assert.deepEqual(over, []);
            if ((await parts.count()) > 0) {
              await parts.first().scrollIntoViewIfNeeded();
              const how = { within: `${within} ${FAR}`, lab: harness.browser };
              assert.deepEqual(await measure(page, { ...how, quiet: QUIET }), []);
              assert.deepEqual(await measureControls(page, how), []);
            }
            assert.deepEqual(view.problems, []);
          } finally {
            await view.close();
          }
        });
      }
  });
