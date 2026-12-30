// The hands and the keys at the other levels of the zoom (docs/canvas-timeline.md section 12): what a
// press on each part shows, and that the keys reach and press all of them in the order of the plan.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { settled } from "../canvas/window.mjs";
import { card, choose, chosen, focused, levels, ORDER, step } from "./window.mjs";

const inLevel = levels();
const at = (zoom, use, options = {}) => inLevel({ scene: `lite-zoom-${zoom}`, ...options }, use);
/** Every part that Tab reaches, until it comes to `last`. */
async function walk(page, last, each = async () => {}) {
  const order = [];
  for (let i = 0; i < 80 && order.at(-1) !== last; i++) {
    await page.keyboard.press("Tab");
    const id = await focused(page);
    if (id === null || id === order.at(-1)) continue;
    order.push(id);
    await each(id);
  }
  return order.join(" ");
}

describe("25 %", { concurrency: 4 }, () => {
  test("a press on a card shows the steps, and begins with the one that waits", () =>
    at(25, async (page) => {
      await card(page, "csv").click();
      const { zoom, place, step: open, focus } = await chosen(page);
      assert.deepEqual([zoom, place, open, focus], [60, null, null, "c3"]);
      assert.equal(await page.locator(".cv-l-step").count(), 15);
    }));

  test("a press begins with the step that is being done where none waits", () =>
    at(25, async (page) => {
      await card(page, "spd").click();
      assert.equal((await chosen(page)).focus, "s3");
    }));

  test("the yellow bar opens the view of applying", () =>
    inLevel(
      { scene: "lite-apply", choice: { page: null, zoom: 25, place: null } },
      async (page) => {
        await page.locator(".cv-l-bar.cv-l-waits").click();
        assert.equal((await chosen(page)).page.kind, "apply");
        await page.locator(".cv-l-world").waitFor({ state: "detached" });
      },
    ));

  test("the keys reach each card and press it, and go on at its step", () =>
    at(25, async (page) => {
      assert.equal(await walk(page, "spd"), "bud doc csv spd");
      await page.keyboard.press("Enter");
      assert.equal((await chosen(page)).zoom, 60);
      assert.equal(await focused(page), "s3");
      await choose(page, { zoom: 25 });
      await card(page, "bud").focus();
      await page.keyboard.press("Space");
      assert.equal((await chosen(page)).zoom, 60);
      assert.equal(await focused(page), "b3");
    }));

  test("the keys press the yellow bar", () =>
    inLevel(
      { scene: "lite-apply", choice: { page: null, zoom: 25, place: null } },
      async (page) => {
        await walk(page, "spd");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Enter");
        assert.equal((await chosen(page)).page.kind, "apply");
      },
    ));
});

describe("60 %", { concurrency: 4 }, () => {
  test("a press on a step shows it at 100 % with its card open", () =>
    at(60, async (page) => {
      await step(page, "b2").click();
      const { zoom, place, step: open, focus } = await chosen(page);
      assert.deepEqual([zoom, place, open, focus], [100, null, "b2", "b2"]);
      await page.locator(".cv-world").waitFor();
      const name = await page.locator('.cv-world [data-step="b2"] .cv-name').innerText();
      await page.getByRole("dialog", { name }).waitFor();
    }));

  test("the keys reach each step in the order of the plan and press it", () =>
    at(60, async (page) => {
      assert.equal(await walk(page, "s4"), ORDER);
      await page.keyboard.press("Space");
      assert.deepEqual([(await chosen(page)).zoom, (await chosen(page)).step], [100, "s4"]);
      await page.locator(".cv-pop").waitFor();
      await choose(page, { zoom: 60, step: null });
      await step(page, "d1").focus();
      await page.keyboard.press("Enter");
      assert.deepEqual([(await chosen(page)).zoom, (await chosen(page)).step], [100, "d1"]);
    }));
});

describe("200 %", { concurrency: 4 }, () => {
  const isMiddle = async (page, id) => {
    const { x, width } = await step(page, id).boundingBox();
    return Math.abs(x + width / 2 - (1440 - 338) / 2) <= 1;
  };

  test("a press on a block brings it to the middle, and opens no card", () =>
    at(200, async (page, view) => {
      // What is seen of it beside the panel.
      await step(page, "b3").click({ position: { x: 30, y: 60 } });
      await settled(view);
      const { zoom, step: open, focus } = await chosen(page);
      assert.deepEqual([zoom, open, focus], [200, null, "b3"]);
      assert.ok(await isMiddle(page, "b3"));
      assert.equal(await page.locator(".cv-pop").count(), 0);
    }));

  test("the keys reach each block in the order of the plan, bring it into view and press it", () =>
    at(200, async (page, view) => {
      const { width, height } = page.viewportSize();
      const order = await walk(page, "s4", async (id) => {
        const box = await step(page, id).boundingBox();
        const isSeen = box.x >= 0 && box.x + box.width <= width - 338;
        assert.ok(isSeen && box.y >= 44 && box.y + box.height <= height, `${id} is in view`);
      });
      assert.equal(order, ORDER);
      await page.keyboard.press("Enter");
      await settled(view);
      assert.equal((await chosen(page)).focus, "s4");
      assert.ok(await isMiddle(page, "s4"));
      assert.equal(await focused(page), "s4");
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Space");
      assert.equal((await chosen(page)).focus, "s3");
    }));

  test("the level before goes on at the step that was pressed", () =>
    at(200, async (page) => {
      await step(page, "b3").click({ position: { x: 30, y: 60 } });
      await page.getByRole("button", { name: "Smaller", exact: true }).click();
      assert.deepEqual([(await chosen(page)).zoom, (await chosen(page)).focus], [100, "b3"]);
    }));
});

describe("motion", { concurrency: 3 }, () => {
  const moving = (page) =>
    page
      .locator(".cv-l-world")
      .evaluate((world) => world.getAnimations({ subtree: true }).map((one) => one.animationName));
  for (const zoom of [25, 60, 200])
    test(`nothing moves at ${zoom} % for a person who asked for less of it`, () =>
      at(zoom, async (page) => assert.deepEqual(await moving(page), [])));
  test("the line to a step that is being done moves for everybody else", () =>
    at(200, async (page) => assert.ok((await moving(page)).includes("cv-flows")), {
      motion: true,
    }));
});
