// Two answers side by side as they stand in the window: in both languages and both kinds of brightness
// every text can be read, and only the examples whose answers differ are marked.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { answered, button, card, said, SCENES, VIEWS, withTwo } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

describe("the view of two answers", { concurrency: 2 }, () => {
  for (const scene of SCENES)
    for (const language of ["en", "ko"])
      for (const theme of ["light", "dark"])
        test(`can be read (${scene}, ${language}, ${theme})`, () =>
          withTwo(harness, scene, { language, theme }, async (_view, page) => {
            const within = VIEWS[scene].root;
            assert.deepEqual(await measure(page, { within, quiet: ":disabled" }), []);
            assert.deepEqual(await measureControls(page, { within }), []);
          }));

  for (const scene of SCENES) {
    const within = VIEWS[scene].root;
    const quiet = ":disabled";
    test(`can be read after the answer (${scene})`, () =>
      withTwo(harness, scene, {}, async (view, page) => {
        await answered(view, scene, { taken: "b" });
        await said(page, "You chose at 14:31").waitFor();
        assert.deepEqual(await measure(page, { within, quiet }), []);
      }));

    // The lowest window with room for the whole timeline: the notice takes some of it.
    test(`can be read while the host is away (${scene})`, () =>
      withTwo(harness, scene, { size: { width: 1180, height: 860 } }, async (view, page) => {
        await view.send({ type: "host", host: { state: "away" } });
        await said(page, "No updates since 14:31").waitFor();
        assert.deepEqual(await measure(page, { within, quiet }), []);
        if (scene !== "pro-two") return;
        const cards = await page.locator(".tl-two-card").last().boundingBox();
        const words = await page.locator(".tl-two-words").boundingBox();
        assert.ok(cards.y + cards.height <= words.y, "The words stand below the cards");
      }));
  }

  test("can be read with the field for own words", () =>
    withTwo(harness, "lite-two", {}, async (_view, page) => {
      await button(page, "Neither, write my own").click();
      await page.getByRole("textbox", { name: "Your own answer" }).fill("Ask for the format");
      assert.deepEqual(await measure(page, { within: ".cv-two" }), []);
    }));

  for (const scene of SCENES)
    test(`marks the examples that differ and no other (${scene})`, () =>
      withTwo(harness, scene, {}, async (_view, page) => {
        for (const agent of ["Codex", "Claude"]) {
          const rows = card(page, agent).locator("[data-example]");
          assert.deepEqual(await rows.evaluateAll((all) => all.map((one) => one.dataset.example)), [
            "differ",
            "differ",
            "same",
          ]);
        }
        if (scene !== "lite-two") return;
        // On the canvas the ground says so.
        const grounds = await card(page, "Codex")
          .locator("[data-example]")
          .evaluateAll((all) => all.map((one) => getComputedStyle(one).backgroundColor));
        assert.equal(grounds[0], grounds[1]);
        assert.notEqual(grounds[0], grounds[2]);
      }));
});
