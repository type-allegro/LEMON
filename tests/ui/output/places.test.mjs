// The commands of a step where the two screens show them (docs/inside.md section 10): the card of a
// step on the canvas, the tab `Step` and the page of a step on the timeline, and what a press on a clip
// opens in the wide window and in the narrow one.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { commandOf, FIRST, HERE, several, STEP } from "./commands.ts";
import {
  choose,
  EACH,
  FAILED,
  LOOKS,
  NONE,
  PASSED,
  press,
  row,
  RUNNING,
  settled,
  SHORTER,
  time,
  withPlace,
} from "./open.mjs";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const at = (name, options, run) => withPlace(harness, name, { answers: SHORTER, ...options }, run);
const commands = (out) => out.locator(".out-command").allInnerTexts();
const text = (out, id) => row(out, id).locator(".out-text");
const isFocused = (locator) => locator.evaluate((one) => one === document.activeElement);
const EIGHT = several(8, time(40));
const parts = (...ids) => ids.map((id) => `npm run part-${id}`);
const NARROW = { width: 360, height: 760 };

/** The place, and how many commands it shows before `Show all`. */
const MOST = { card: 3, tab: 6, page: 6 };

for (const [name, most] of Object.entries(MOST))
  describe(`the ${name} of a step`, { concurrency: 3 }, () => {
    test("without a command has no such part", () =>
      at(name, {}, async ({ out }) => assert.equal(await out.count(), 0)));

    test("with one command has it, and its output on a press", () =>
      at(name, { events: several(1, time(40)) }, async ({ view, out }) => {
        assert.equal(await out.getByRole("heading").innerText(), "Commands");
        assert.deepEqual(await commands(out), parts(1));
        assert.equal(await out.locator(".out-all").count(), 0);
        await press(view, out, FIRST);
        assert.match(await text(out, FIRST).innerText(), /^Checked 41 files/);
        assert.deepEqual(await view.calls("app.output"), [{ project: HERE, event: FIRST }]);
      }));

    test(`with eight has the newest ${most}, and all on a press`, () =>
      at(name, { events: EIGHT }, async ({ out }) => {
        const all = [8, 7, 6, 5, 4, 3, 2, 1];
        assert.deepEqual(await commands(out), parts(...all.slice(0, most)));
        await out.getByRole("button", { name: "Show all", exact: true }).click();
        assert.deepEqual(await commands(out), parts(...all));
      }));

    test("has the last line of a long output and its command in view", () =>
      at(name, { events: EACH }, async ({ view, place, out }) => {
        await press(view, out, FAILED);
        const [box, own] = [text(out, FAILED), row(out, FAILED)];
        const isIn = await own.evaluate((one) => {
          let frame = one.parentElement;
          while (!/auto|scroll/.test(getComputedStyle(frame).overflowY))
            frame = frame.parentElement;
          const [a, b] = [one.getBoundingClientRect(), frame.getBoundingClientRect()];
          return a.top >= b.top && a.bottom <= b.bottom && b.bottom <= innerHeight;
        });
        assert.ok(isIn);
        assert.equal(await place.count(), 1);
        const left = await box.evaluate((one) => [
          one.scrollHeight - one.clientHeight - one.scrollTop <= 1,
          one.clientHeight % 21,
        ]);
        assert.deepEqual(left, [true, 0]);
      }));

    for (const { language, theme } of LOOKS)
      test(`is readable in ${language}, ${theme}`, () =>
        at(name, { events: EACH, language, theme }, async ({ view, page, out }) => {
          if (name === "card") await out.locator(".out-all").click();
          for (const id of [NONE, FAILED, RUNNING]) {
            await press(view, out, id);
            assert.deepEqual(await measure(page, { within: ".out", quiet: ":disabled" }), []);
            await press(view, out, id);
          }
          assert.deepEqual(await measureControls(page, { within: ".out" }), []);
        }));
  });

describe("what these places showed before", { concurrency: 2 }, () => {
  /** The top edge of the part, and where what stood there before ends. */
  const edges = (place, before) =>
    place.evaluate((one, before) => {
      const all = [...one.querySelectorAll(before)].map((it) => it.getBoundingClientRect().bottom);
      return [
        all.length,
        Math.max(...all) <= one.querySelector(".out").getBoundingClientRect().top,
      ];
    }, before);

  test("stands above the commands on the card", () =>
    at("card", { events: EIGHT }, async ({ place }) => {
      const [count, isAbove] = await edges(place, ":scope > :not(.out)");
      assert.ok(count >= 5 && isAbove);
    }));

  test("stands above the commands in the tab", () =>
    at("tab", { events: EIGHT }, async ({ place }) => {
      const [count, isAbove] = await edges(place, ".tl-sinfo > :not(.out)");
      assert.ok(count >= 6 && isAbove);
    }));

  test("the card stays in the window and beside its block while an output unfolds", () =>
    at("card", { events: EACH }, async ({ view, page, place, out }) => {
      for (const id of [FAILED, RUNNING, NONE]) {
        await press(view, out, id);
        const card = await place.boundingBox();
        const room = page.viewportSize();
        assert.ok(card.y >= 44 && card.y + card.height <= room.height, `${id}`);
      }
      const block = await page.locator(`.cv [data-step="${STEP}"]`).first().boundingBox();
      const card = await place.boundingBox();
      assert.ok(card.x >= block.x + block.width || card.x + card.width <= block.x);
    }));

  test("the card closes on Esc from inside an output", () =>
    at("card", { events: EACH }, async ({ view, page, place, out }) => {
      await press(view, out, FAILED);
      await text(out, FAILED).focus();
      await page.keyboard.press("Escape");
      await place.waitFor({ state: "detached" });
    }));
});

describe("a press on the clip of a command", { concurrency: 2 }, () => {
  test("opens the tab `Step` with it in the wide window", () =>
    at("tab", { events: EACH, isShown: false }, async ({ view, page, place }) => {
      await page.locator(`[data-clip][data-step="${STEP}"][data-look="work"]`).last().click();
      await settled(view);
      const out = place.locator(".out");
      assert.equal((await commands(out)).length, 4);
      await press(view, out, FAILED);
      assert.match(await text(out, FAILED).innerText(), /# fail 1$/);
    }));

  test("opens the page of its step in the narrow window", () =>
    at(
      "page",
      { scene: "pro-list", events: EACH, size: NARROW, isShown: false },
      async ({ view, page }) => {
        await page.locator(`[data-piece][data-step="${STEP}"]`).last().click();
        await settled(view);
        const out = page.locator(".tl-step .out");
        assert.equal((await commands(out)).length, 4);
        await press(view, out, PASSED);
        assert.match(await text(out, PASSED).innerText(), /^Checked 41 files/);
      },
    ));
});

describe("an earlier moment", { concurrency: 2 }, () => {
  test("has the commands until then as they stood, and their output as it is now", () =>
    at("page", { events: EACH }, async ({ view, page, out }) => {
      // Half a minute long, the check that failed was running then.
      await choose(view, { at: time(37.2) });
      await settled(view);
      const names = await out
        .locator(".out-row")
        .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
      assert.deepEqual(names, [
        "Output of npm test, Running, 14:27",
        "Output of npm run lint, Succeeded, 14:26",
      ]);
      await press(view, out, FAILED);
      assert.deepEqual(await row(out, FAILED).locator(".out-line > span").allInnerTexts(), [
        ...["Exit 1", "Ran 12 s", "The first 1.2 MB are not shown"],
      ]);
      assert.match(await text(out, FAILED).innerText(), /# fail 1$/);
      await choose(view, { at: null });
      await settled(view);
      assert.equal(await out.locator(".out-row").count(), 4);
      // What was unfolded stays so.
      assert.equal(await text(out, FAILED).count(), 1);
      assert.equal(await page.locator(".tl-step").count(), 1);
    }));

  test("before its first command has no such part", () =>
    at(
      "page",
      { events: [commandOf({ id: FIRST, text: "npm test", at: time(40) })] },
      async (all) => {
        assert.equal(await all.out.count(), 1);
        await choose(all.view, { at: time(37) });
        await settled(all.view);
        assert.equal(await all.out.count(), 0);
      },
    ));
});

describe("a window of 360 px", { concurrency: 2 }, () => {
  for (const { language, theme } of LOOKS)
    test(`has the commands on the page of the step, ${language}, ${theme}`, () =>
      at("page", { events: EACH, language, theme, size: NARROW }, async ({ view, page, out }) => {
        for (const id of [NONE, FAILED, RUNNING]) {
          await press(view, out, id);
          assert.deepEqual(await measure(page, { within: ".out" }), []);
        }
        assert.deepEqual(await measureControls(page, { within: ".out" }), []);
        // The page itself does not move sideways.
        const wide = await page.evaluate(() => document.querySelector(".tl-step").scrollWidth);
        assert.equal(wide, NARROW.width);
      }));
});

describe("the keys", { concurrency: 2 }, () => {
  test("alone read an output on the card, and Esc gives the focus back", () =>
    at("card", { events: EACH }, async ({ view, page, place, out }) => {
      const own = row(out, FAILED).locator(".out-row");
      for (let i = 0; i < 12 && !(await isFocused(own)); i += 1) await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await settled(view);
      await page.keyboard.press("Tab");
      assert.ok(await isFocused(text(out, FAILED)));
      await page.keyboard.press("Escape");
      await place.waitFor({ state: "detached" });
    }));

  test("that scroll an output do not move the time", () =>
    at("tab", { events: EACH }, async ({ view, page, out }) => {
      await press(view, out, FAILED);
      const box = text(out, FAILED);
      await box.focus();
      // The browser takes a moment to scroll, and a key within it can count for nothing.
      const rests = () => page.waitForTimeout(400);
      await page.keyboard.press("Home");
      await page.waitForFunction(() => document.querySelector(".out-text").scrollTop === 0);
      await rests();
      await page.keyboard.press("Space");
      await page.waitForFunction(() => document.querySelector(".out-text").scrollTop > 0);
      await rests();
      for (const key of ["ArrowLeft", "ArrowRight"]) await page.keyboard.press(key);
      await settled(view);
      const state = await page.evaluate(async () => {
        const { at, playing } = (await window.harness.app.timeline()).useTimeline.getState();
        return { at, playing };
      });
      assert.deepEqual(state, { at: null, playing: false });
      assert.ok(await isFocused(box));
    }));
});
