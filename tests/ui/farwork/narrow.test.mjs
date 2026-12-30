// What a conversation of a paired computer did on the timeline of a narrow window
// (docs/canvas-timeline.md section 15.2).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { withBench } from "../bench/open.ts";
import { openHarness } from "../harness.ts";
import { measure } from "../measure.ts";
import { SIZES } from "../narrowtime/open.ts";
import { LONG_COMPUTER } from "../setup/table.ts";
import { computersAre, NAS, withFar } from "./there.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const SCENE = "pro-list";
/** What is dimmed on purpose, as in the tests of that screen. */
const OWN = { within: ".tl-n", quiet: ".tl-n-pale, .tl-n-faint, :disabled" };
const LONG = { ...NAS, name: LONG_COMPUTER };
const piecesOf = (page) =>
  page.locator("[data-piece]").evaluateAll((all) =>
    all.map((one) => {
      const { x, y, width, height } = one.getBoundingClientRect();
      return { look: one.dataset.look, name: one.className, x, y, width, height };
    }),
  );
const labels = (page) => page.locator("b .where");
const isCut = (label) =>
  label.locator(".where-name").evaluate((name) => name.scrollWidth > name.clientWidth);

for (const [name, size] of Object.entries(SIZES))
  describe(`a window of ${size.width} pixels (${name})`, { concurrency: 2 }, () => {
    test("has the pieces where they would be here, and the name in the head of the column", async () => {
      let here;
      await withBench(harness, { scene: SCENE, size }, async (_, page) => {
        await page.locator(".tl-n-line").waitFor();
        here = await piecesOf(page);
      });
      const moves = [{ on: NAS, convs: ["t2"] }];
      await withFar(harness, { scene: SCENE, size, moves }, async (_, page) => {
        await page.locator(".tl-n-line").waitFor();
        assert.deepEqual(await piecesOf(page), here);
        assert.deepEqual(await labels(page).allInnerTexts(), ["nas"]);
        assert.equal(await isCut(labels(page)), false);
        assert.deepEqual(await measure(page, OWN), []);
      });
    });

    test("ends a long name with an ellipsis, inside of its column", () =>
      withFar(
        harness,
        { scene: SCENE, size, moves: [{ on: LONG, convs: ["t1", "t2"] }] },
        async (_, page) => {
          const label = labels(page).first();
          await label.waitFor();
          assert.equal(await isCut(label), true);
          const apart = await label.evaluate((one) => {
            const next = one.closest("b").nextElementSibling;
            return next.getBoundingClientRect().left - one.getBoundingClientRect().right;
          });
          assert.ok(apart >= 4, `${apart} px to the next column`);
          // Also in the last column, which ends near the edge of the window.
          const more = await page
            .locator(".tl-n")
            .evaluate((one) => one.scrollWidth - one.clientWidth);
          assert.equal(more, 0);
          assert.deepEqual(await measure(page, OWN), []);
        },
      ));
  });

test("a piece has no colour and opens nothing while its computer is away", () =>
  withFar(harness, { scene: SCENE, moves: [{ on: NAS, convs: ["t2"] }] }, async (view, page) => {
    await page.locator(".tl-n-line").waitFor();
    const count = (await piecesOf(page)).length;
    assert.equal(await page.locator(".tl-n-mute").count(), 0);
    await computersAre(view, [{ ...NAS, state: "away" }]);
    const muted = page.locator(".tl-n-mute");
    await muted.first().waitFor();
    assert.equal((await piecesOf(page)).length, count);
    const all = await muted.evaluateAll((own) =>
      own.map((one) => [one.className.includes("kit-of-"), one.dataset.step ?? null, one.tagName]),
    );
    for (const [hasColour, step, tag] of all)
      assert.deepEqual([hasColour, step, tag === "BUTTON"], [false, null, false]);
    assert.equal(await labels(page).first().getAttribute("data-away"), "");
  }));
