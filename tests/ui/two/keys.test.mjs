// Two answers side by side with the keyboard alone, and in a window without room for the whole view.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure } from "../measure.ts";
import { button, SCENES, VIEWS, withTwo } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

describe("with the keyboard", { concurrency: 2 }, () => {
  for (const scene of SCENES) {
    test(`every button and field is reached (${scene})`, () =>
      withTwo(harness, scene, {}, async (_view, page) => {
        const { root } = VIEWS[scene];
        const all = await page
          .locator(`${root} :is(button, input, textarea):not(:disabled)`)
          .evaluateAll((found) => found.map((one, i) => ((one.dataset.nth = i), i)));
        assert.ok(all.length >= 5, `${all.length} controls`);
        const reached = new Set();
        for (let i = 0; i < 40 && reached.size < all.length; i++) {
          await page.keyboard.press("Tab");
          const nth = await page.evaluate(() => document.activeElement?.dataset.nth ?? null);
          if (nth !== null) reached.add(Number(nth));
        }
        assert.deepEqual(
          [...reached].sort((a, b) => a - b),
          all,
        );
      }));

    test(`Escape leaves the view (${scene})`, () =>
      withTwo(harness, scene, {}, async (view, page) => {
        await page.keyboard.press("Escape");
        await page.locator(VIEWS[scene].root).waitFor({ state: "detached" });
        assert.equal((await view.calls("coderun.resolve")).length, 0);
      }));

    test(`the focus goes to what was chosen (${scene})`, () =>
      withTwo(harness, scene, {}, async (_view, page) => {
        await button(page, `${VIEWS[scene].use} April 3`).focus();
        await page.keyboard.press("Enter");
        await page.waitForFunction(() =>
          /You chose at 14:31/.test(document.activeElement?.textContent ?? ""),
        );
      }));
  }

  test("Escape closes the field on the canvas first, and the words stay", () =>
    withTwo(harness, "lite-two", {}, async (_view, page) => {
      await button(page, "Neither, write my own").press("Enter");
      await page.keyboard.type("Ask");
      await page.keyboard.press("Escape");
      const own = button(page, "Neither, write my own");
      assert.ok(await own.evaluate((one) => one === document.activeElement));
      await own.press("Enter");
      const field = page.getByRole("textbox", { name: "Your own answer" });
      assert.equal(await field.inputValue(), "Ask");
    }));

  test("Escape leaves the timeline's view from its field", () =>
    withTwo(harness, "pro-two", {}, async (_view, page) => {
      await page.getByRole("textbox", { name: "Your own answer" }).press("Escape");
      await page.locator(VIEWS["pro-two"].root).waitFor({ state: "detached" });
    }));
});

describe("without room for the whole view", { concurrency: 2 }, () => {
  const SIZES = {
    "lite-two": [
      [1180, 700],
      [900, 700],
      [480, 900],
      [360, 700],
    ],
    "pro-two": [
      [1180, 860],
      [1440, 800],
      [900, 860],
      [480, 900],
      [360, 700],
    ],
  };
  for (const scene of SCENES)
    for (const [width, height] of SIZES[scene])
      test(`it can be read (${scene}, ${width}x${height})`, () =>
        withTwo(harness, scene, { language: "ko", size: { width, height } }, async (_v, page) => {
          const { root } = VIEWS[scene];
          assert.deepEqual(await measure(page, { within: root, quiet: ":disabled" }), []);
          const wide = await page
            .locator(`${root}, ${root} > *`)
            .evaluateAll((all) => all.map((one) => one.scrollWidth - one.clientWidth));
          assert.ok(Math.max(...wide) <= 1, `It is wider than the window: ${wide}`);
        }));

  test("the timeline has its cards, the words, the code and the field below each other", () =>
    withTwo(harness, "pro-two", { size: { width: 1440, height: 800 } }, async (_view, page) => {
      const tops = [];
      for (const part of ["-cards", "-agree", "-codes", "-own"])
        tops.push((await page.locator(`.tl-two${part}`).boundingBox()).y);
      assert.deepEqual(
        tops,
        [...tops].sort((a, b) => a - b),
      );
      assert.equal(await page.locator(".tl-two-rows").count(), 0);
    }));
});
