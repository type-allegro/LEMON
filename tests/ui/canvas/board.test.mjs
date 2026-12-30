// The board of the canvas (docs/canvas-timeline.md section 12): it is dragged, turned with the wheel
// and walked with the keys, and it shows its levels one after the other.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { block, EMPTY, place, settled, windows } from "./window.mjs";

const inWindow = windows();
const open = (use, options = {}) =>
  inWindow({ scene: "lite-now", ...options }, async (view, page) => {
    await page.locator(".cv-end").waitFor();
    await settled(view);
    await use(view, page);
    assert.deepEqual(view.problems, []);
  });
const isChosen = (page, id) => block(page, id).getAttribute("aria-expanded");
const level = (page) => page.locator(".cv-levels b").innerText();
const dots = (page) =>
  page.locator(".cv-ground").evaluate((one) => getComputedStyle(one).backgroundPosition);

describe("the hands", { concurrency: 5 }, () => {
  test("dragging moves the plan and the dots below it, and chooses nothing", () =>
    open(async (_view, page) => {
      const before = await place(page);
      // From a block: a press that goes on is no click.
      const { x, y } = await block(page, "b1").boundingBox();
      await page.mouse.move(x + 20, y + 10);
      await page.mouse.down();
      await page.mouse.move(x - 40, y - 20, { steps: 4 });
      await page.mouse.up();
      const after = await place(page);
      assert.deepEqual([after.x - before.x, after.y - before.y], [-60, -30]);
      assert.equal(await dots(page), `${after.x + 10}px ${after.y + 6}px`);
      assert.equal(await isChosen(page, "b1"), "false");
      assert.equal(await page.locator(".cv-percent.cv-over").count(), 1);
    }));

  test("the wheel moves it up and down, and sideways with Shift", () =>
    open(async (_view, page) => {
      const before = await place(page);
      await page.mouse.move(EMPTY.x, EMPTY.y);
      await page.mouse.wheel(0, 120);
      await page.mouse.wheel(30, 0);
      assert.deepEqual(await place(page), { x: before.x - 30, y: before.y - 120 });
      await page.keyboard.down("Shift");
      await page.mouse.wheel(0, 50);
      await page.keyboard.up("Shift");
      assert.deepEqual(await place(page), { x: before.x - 80, y: before.y - 120 });
    }));

  test("the plan cannot be lost", () =>
    open(async (_view, page) => {
      await page.mouse.move(EMPTY.x, EMPTY.y);
      await page.mouse.wheel(9000, 9000);
      const world = await page.locator(".cv-world").boundingBox();
      assert.ok(world.x + world.width >= 119 && world.y + world.height >= 119);
    }));

  test("a click chooses a step, the same again and the ground let it go", () =>
    open(async (_view, page) => {
      await block(page, "b1").click();
      assert.equal(await isChosen(page, "b1"), "true");
      await block(page, "b1").click();
      assert.equal(await isChosen(page, "b1"), "false");
      await block(page, "s1").click();
      assert.equal(await isChosen(page, "s1"), "true");
      await page.mouse.click(EMPTY.x, EMPTY.y);
      assert.equal(await isChosen(page, "s1"), "false");
    }));
});

describe("the levels", { concurrency: 5 }, () => {
  test("Ctrl and the wheel go to the next one, and the plan stands by itself again", () =>
    open(async (_view, page) => {
      await page.mouse.move(EMPTY.x, EMPTY.y);
      await page.mouse.wheel(0, 40);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, 40);
      assert.equal(await level(page), "100%");
      await page.mouse.wheel(0, 40);
      assert.equal(await level(page), "60%");
      // Its four lists stand in the middle of the room beside the panel.
      assert.deepEqual(await place(page), { x: (1440 - 338 - 656) / 2, y: 0 });
      await page.mouse.wheel(0, -70);
      await page.keyboard.up("Control");
      assert.equal(await level(page), "100%");
    }));

  test("the buttons go through all of them, and the closest one begins at the chosen step", () =>
    open(async (view, page) => {
      const [out, into] = ["Smaller", "Larger"].map((name) =>
        page.getByRole("button", { name, exact: true }),
      );
      await block(page, "s1").click();
      await into.click();
      assert.equal(await level(page), "200%");
      assert.equal(await into.isDisabled(), true);
      await settled(view);
      const { x, width } = await page.locator('.cv-l-world [data-step="s1"]').boundingBox();
      // The middle of the room beside the panel.
      assert.ok(Math.abs(x + width / 2 - (1440 - 338) / 2) <= 1);
      for (const shown of ["100%", "60%", "25%"]) {
        await out.click();
        assert.equal(await level(page), shown);
      }
      assert.equal(await out.isDisabled(), true);
    }));

  test("a double click on a block goes to the closest one", () =>
    open(async (_view, page) => {
      await block(page, "c1").dblclick();
      assert.equal(await level(page), "200%");
      assert.equal(await page.locator(".cv-pop").count(), 0);
    }));

  test("fitting shows the level at which all of the plan is in view", () =>
    open(async (view, page) => {
      const fit = page.getByRole("button", { name: "Fit" });
      await fit.click();
      assert.equal(await level(page), "100%");
      await page.setViewportSize({ width: 1440, height: 620 });
      await settled(view);
      await fit.click();
      assert.equal(await level(page), "60%");
      await page.setViewportSize({ width: 800, height: 420 });
      await settled(view);
      await fit.click();
      assert.equal(await level(page), "25%");
      await page.keyboard.press("+");
      assert.equal(await level(page), "60%");
    }));
});

describe("the keys", { concurrency: 5 }, () => {
  test("a block answers Enter and the space bar", () =>
    open(async (_view, page) => {
      const focused = () => page.evaluate(() => document.activeElement?.dataset.step ?? null);
      await block(page, "b1").focus();
      await page.keyboard.press("Enter");
      assert.equal(await isChosen(page, "b1"), "true");
      // The card of the step has the focus while it is open, and Esc gives it back to the block.
      await page.keyboard.press("Escape");
      assert.equal(await isChosen(page, "b1"), "false");
      assert.equal(await focused(), "b1");
      await page.keyboard.press("Space");
      assert.equal(await isChosen(page, "b1"), "true");
    }));

  test("the focus brings a block into view, down each feature", () =>
    open(
      async (_view, page) => {
        const order = [];
        for (let i = 0; i < 60 && order.at(-1) !== "s4"; i++) {
          await page.keyboard.press("Tab");
          const id = await page.evaluate(() => document.activeElement?.dataset.step ?? null);
          if (id === null) continue;
          order.push(id);
          const box = await block(page, id).boundingBox();
          assert.ok(box.x >= 19 && box.x + box.width <= 881, `${id} at ${box.x}`);
          assert.ok(box.y >= 44 + 19 && box.y + box.height <= 600 - 75, `${id} at ${box.y}`);
        }
        assert.equal(order.join(" "), "b1 b2 b3 b4 b5 d1 d2 c1 c2 c3 c4 s1 s2 s3 s4");
      },
      { size: { width: 900, height: 600 } },
    ));
});

describe("the pills", { concurrency: 5 }, () => {
  const fromApp = (sample) => sample.state.calls.forEach((call) => (call.origin = "app"));
  const nobody = (sample) => {
    sample.state.calls = [];
    sample.agents.forEach((agent) => (agent.connected = "no"));
  };
  for (const [name, change, text, buttons] of [
    [
      "work that was started in LEMON is named as that",
      fromApp,
      "Work started in LEMON Message Ctrl L",
      ["Message\nCtrl L"],
    ],
    [
      "with no conversation and no connected agent it leads to the settings",
      nobody,
      "No chat to follow Connect in Settings",
      ["Connect in Settings"],
    ],
    [
      "with no conversation and an agent that is connected it says so alone",
      (sample) => void (sample.state.calls = []),
      "No chat to follow",
      [],
    ],
  ])
    test(name, () =>
      open(
        async (_view, page) => {
          const pill = page.locator(".cv-follow");
          assert.equal((await pill.innerText()).replace(/\s+/g, " ").trim(), text);
          assert.deepEqual(await pill.getByRole("button").allInnerTexts(), buttons);
        },
        { change },
      ),
    );

  for (const [width, left, text] of [
    [1440, 424, "Following the Claude Code chat Message Ctrl L"],
    // It gives up the keys and then its words, so that it ends before the panel begins. The mark says
    // whose conversation it is.
    [1000, 300, "Following the Claude Code chat Message"],
    [760, 270, "Message"],
  ])
    test(`in a window of ${width} the conversation stands at ${left}`, () =>
      open(
        async (_view, page) => {
          const pill = page.locator(".cv-follow");
          assert.equal((await pill.boundingBox()).x, left);
          assert.equal((await pill.innerText()).replace(/\s+/g, " ").trim(), text);
          // It ends before the panel begins.
          const { x } = await page.locator(".cv-panel").boundingBox();
          const box = await pill.boundingBox();
          assert.ok(box.x + box.width <= x, `${box.x + box.width}, ${x}`);
        },
        { size: { width, height: 900 } },
      ));
});
