// F6 and Shift F6 reach every region of a window (docs/desktop.md section 15.4), and nothing that is put
// away gets the focus. Tab goes around every window in trees-en.test.mjs.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { openShot, WINDOWS } from "./windows.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

describe("F6 reaches every region, forwards and backwards", { concurrency: 4 }, () => {
  const regionsOf = (page) =>
    page.evaluate(() => {
      const all = [...document.querySelectorAll("[data-region]")];
      return all.filter((one) => one.checkVisibility() && !one.closest("[inert]")).length;
    });
  const here = (page) =>
    page.evaluate(() => {
      const all = [...document.querySelectorAll("[data-region]")];
      const seen = all.filter((one) => one.checkVisibility() && !one.closest("[inert]"));
      return seen.findIndex((one) => one.contains(document.activeElement));
    });
  const isSmall = (name) => /small|narrow/.test(name);
  const SIZES = [
    ["at its size", {}],
    ["in the smallest window", { size: { width: 480, height: 640 } }],
  ];
  // One window for each arrangement of regions; the others have the same ones.
  const NAMES = [
    "lite-ask",
    "lite-start",
    "lite-done",
    "pro-ask",
    "pro-two",
    "pro-first",
    "pro-calm",
  ];
  for (const [how, more] of SIZES)
    for (const shot of WINDOWS.filter(({ name }) => NAMES.includes(name) && !isSmall(name)))
      test(`${shot.name} ${how}`, async () => {
        const view = await openShot(harness, shot, more);
        const { page } = view;
        try {
          await page.evaluate(() => document.activeElement?.blur());
          const count = await regionsOf(page);
          for (const [key, step] of [
            ["F6", 1],
            ["Shift+F6", -1],
          ]) {
            const passed = [];
            for (let i = 0; i < count + 1; i += 1) {
              await page.keyboard.press(key);
              passed.push(await here(page));
            }
            const first = passed[0];
            const wanted = Array.from(
              { length: count + 1 },
              (_, i) => (((first + i * step) % count) + count) % count,
            );
            assert.deepEqual(passed, wanted, key);
          }
        } finally {
          await view.close();
        }
      });

  test("F6 comes to the chosen tab, not to the first one", async () => {
    const view = await harness.open({ address: "pro:changes" });
    const { page } = view;
    try {
      const isOnChosen = () =>
        page.evaluate(() => document.activeElement?.matches('[role=tab][aria-selected="true"]'));
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press("F6");
        const tab = await page.evaluate(
          () => document.activeElement?.getAttribute("role") === "tab",
        );
        if (tab)
          assert.ok(
            await isOnChosen(),
            await page.evaluate(() => document.activeElement.textContent),
          );
      }
    } finally {
      await view.close();
    }
  });
});
