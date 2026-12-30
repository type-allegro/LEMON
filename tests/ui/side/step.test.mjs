// The card of a step beside its block (docs/canvas-timeline.md section 12, SPEC.md 7.3): it opens, stands
// inside the window, closes each way, and has the buttons of the section.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { setBack } from "../story/undone.ts";
import * as side from "./open.ts";

const { block, choose, chosen, copied, isFocused, named, pop, sent } = side;

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (scene, run, more = {}) =>
  side.withSide(harness, { scene, language: "en", ...more }, run);
const show = async (page, step) => {
  await block(page, step).click();
  await pop(page).waitFor();
};

describe("beside a block", { concurrency: 2 }, () => {
  describe("the card of a step", { concurrency: 3 }, () => {
    test("closes on a second press, on one outside, on Esc and with its button", () =>
      open("lite-now", async (view, page) => {
        const ways = {
          "a second press": () => block(page, "d1").click(),
          "a press on the board": () => page.mouse.click(500, 840),
          "a press on the panel": () => page.locator(".cv-panel h2").first().click(),
          Esc: () => page.keyboard.press("Escape"),
          "its button": () => pop(page).getByRole("button", { name: "Close" }).click(),
        };
        for (const [way, close] of Object.entries(ways)) {
          await show(page, "d1");
          await close();
          await page.waitForFunction(() => !document.querySelector(".cv-pop"));
          assert.equal(await chosen(page, "step"), null, way);
        }
      }));

    test("has the focus and gives it back to its block", () =>
      open("lite-now", async (view, page) => {
        await block(page, "d1").focus();
        await page.keyboard.press("Enter");
        await isFocused(page, ".cv-pop");
        await page.keyboard.press("Escape");
        await isFocused(page, "[data-step='d1']");
      }));

    test("gives way to the card of another step", () =>
      open("lite-now", async (view, page) => {
        await show(page, "d1");
        await block(page, "s3").click();
        await page.waitForFunction(() => window.useCanvas.getState().step === "s3");
        assert.equal(await pop(page).count(), 1);
      }));

    test("stays while the board is pulled, and goes along", () =>
      open("lite-now", async (view, page) => {
        await show(page, "d1");
        const before = await pop(page).boundingBox();
        await page.mouse.move(500, 800);
        await page.mouse.down();
        await page.mouse.move(540, 830, { steps: 3 });
        await choose(page, { place: { x: 40, y: 30 } });
        await page.mouse.up();
        const now = await pop(page).boundingBox();
        assert.deepEqual([now.x - before.x, now.y - before.y], [40, 30]);
      }));

    test("stands beside its block and inside the window, wherever the block is", () =>
      open("lite-now", async (view, page) => {
        const steps = await page
          .locator("button[data-step]")
          .evaluateAll((all) => all.map((one) => one.dataset.step));
        assert.ok(steps.length > 10);
        for (const step of steps) {
          await choose(page, { step });
          await page.waitForFunction((step) => {
            const card = document.querySelector(".cv-pop");
            return card && window.useCanvas.getState().step === step && card.style.left;
          }, step);
          const [card, own] = [
            await pop(page).boundingBox(),
            await block(page, step).boundingBox(),
          ];
          const room = page.viewportSize();
          assert.ok(card.x >= 0 && card.x + card.width <= room.width, step);
          assert.ok(card.y >= 44 && card.y + card.height <= room.height, step);
          assert.ok(card.x >= own.x + own.width || card.x + card.width <= own.x, step);
        }
      }));

    test("of a step that is left says when it is expected to begin, as an estimate", () =>
      open("lite-now", async (view, page) => {
        const step = await page.evaluate(
          () =>
            Object.values(window.harness.sample.plans)
              .find((plan) => plan?.steps.length > 10)
              .steps.find(({ state }) => state === "todo").id,
        );
        await show(page, step);
        assert.match(
          await pop(page).locator(".cv-meta").innerText(),
          /^Expected start\s+\d\d:\d\d\s+Estimate$/i,
        );
      }));

    test("of a step that an undo set back says so with the time, before what is left of it", async () => {
      const { options } = setBack("lite-now", { steps: ["b2"], since: 3 });
      const SAID = { en: "Undone 14:31, to do again", ko: "14:31에 되돌림, 다시 할 일" };
      for (const [language, theme] of [
        ["en", "light"],
        ["ko", "dark"],
        ["en", "dark"],
        ["ko", "light"],
      ])
        await open(
          "lite-now",
          async (view, page) => {
            await choose(page, { step: "b2" });
            await pop(page).waitFor();
            assert.equal(await pop(page).locator(".cv-back").innerText(), SAID[language]);
            // When it is expected to begin again stands where it does for each step that is to do.
            assert.match(await pop(page).locator(".cv-meta").innerText(), /14:\d\d/);
            await choose(page, { step: "b4" });
            await page.waitForFunction(() => !document.querySelector(".cv-back"));
            await choose(page, { step: "b2" });
            await pop(page).locator(".cv-back").waitFor();
            await page.waitForTimeout(200);
            assert.deepEqual(await measure(page, { within: ".cv-pop" }), []);
          },
          { ...options, language, theme },
        );
    });

    test("of a step that waits names its request", () =>
      open("lite-now", async (view, page) => {
        await show(page, "b3");
        const waits = await pop(page).locator(".cv-tasks-waits").innerText();
        assert.match(waits.replace(/\s+/g, " "), /Install date-fns\? Request 1/);
      }));

    test("of a step that came or went says why", () =>
      open("lite-change", async (view, page) => {
        await show(page, "s5");
        assert.match(await pop(page).locator(".cv-reason").innerText(), /^Added at 14:38\. \S/);
        await choose(page, { step: "s4" });
        await page.waitForFunction(() =>
          /^Removed at 14:38\. \S/.test(document.querySelector(".cv-reason")?.textContent ?? ""),
        );
      }));
  });

  describe("its buttons", { concurrency: 3 }, () => {
    // What is said to an agent is typed into the message bar (docs/inside.md section 3).
    test("hand no words to an agent, whoever started its chat", async () => {
      for (const origin of ["called", "app"])
        await open(
          "lite-now",
          async (view, page) => {
            await show(page, "d1");
            assert.deepEqual(await pop(page).getByRole("button").allInnerTexts(), [
              "",
              "Code changes and result",
              "View in Pro",
            ]);
            assert.deepEqual(await copied(view), []);
            assert.deepEqual(await view.calls("session.send"), []);
          },
          {
            change: ({ state }) => {
              for (const call of state.calls) call.origin = origin;
            },
          },
        );
    });

    test("go to the code and to Pro", () =>
      open("lite-now", async (view, page) => {
        await show(page, "d1");
        await named(page, "Code changes and result").click();
        assert.deepEqual(
          [await chosen(page, "zoom"), await chosen(page, "focus"), await chosen(page, "step")],
          [200, "d1", null],
        );
        await show(page, "d1");
        await named(page, "View in Pro").click();
        const [mode, shown, step] = await page.evaluate(() => [
          window.useView.getState().mode,
          window.useTimeline.getState().page,
          window.useTimeline.getState().step,
        ]);
        assert.deepEqual([mode, shown, step], ["pro", "step", "d1"]);
      }));

    test("go on with the chat of a stopped step", () =>
      open(
        "lite-ended",
        async (view, page) => {
          await show(page, "b5");
          await pop(page).getByRole("button", { name: "Go on here" }).click();
          const { session } = await sent(view, "session.resume");
          const calls = await page.evaluate(() => window.harness.sample.state.calls);
          assert.ok(calls.some((call) => call.ended && call.session === session));
          assert.deepEqual(await copied(view), []);
        },
        { answers: { "session.resume": { result: {} } } },
      ));
  });

  describe("the card is readable", { concurrency: 3 }, () => {
    for (const language of ["ko", "en"])
      for (const theme of ["light", "dark"])
        test(`${language}, ${theme}`, () =>
          open(
            "lite-change",
            async (view, page) => {
              for (const step of ["b1", "b4", "b5", "s4", "s5"]) {
                await choose(page, { step });
                await page.waitForFunction(
                  (step) =>
                    window.useCanvas.getState().step === step && document.querySelector(".cv-pop"),
                  step,
                );
                await page.waitForTimeout(60);
                assert.deepEqual(await measure(page, { within: ".cv-pop" }), [], step);
              }
              assert.deepEqual(await measureControls(page, { within: ".cv-pop" }), []);
            },
            { language, theme },
          ));
  });
});
