// The tabs of the tree and of the right column, an earlier moment and the small windows of the workbench,
// in both languages and both themes: nothing is cut, covered or hard to read.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure } from "../measure.ts";
import { pass, settled, withBench } from "./open.ts";
import { backTo, button, isKnown, QUIET, tab } from "./words.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const step = (state) => async (page, language) => {
  await tab(page, language, "time.plan").click();
  await page
    .locator(".tl-pl")
    .filter({ has: page.locator(`[data-state="${state}"]`) })
    .first()
    .click();
};
const LOW = { width: 1200, height: 700 };
const NARROW = { width: 900, height: 700 };
const VIEWS = [
  ["the features", "pro-now", (page, l) => tab(page, l, "time.features").click()],
  ["the functions", "pro-now", (page, l) => tab(page, l, "time.functions").click()],
  ["the plan", "pro-change", (page, l) => tab(page, l, "time.plan").click()],
  ["a step that is done", "pro-now", step("done")],
  ["a step that is being done", "pro-now", step("doing")],
  ["no step", "pro-now", (page, l) => tab(page, l, "time.step").click()],
  [
    "a file in two copies",
    "pro-now",
    (page) => page.locator(".tl-ptab-one", { hasText: "csv.mjs" }).click(),
  ],
  [
    "an earlier moment with a failed check",
    "pro-rewind",
    async (page, language) => {
      await backTo(page, language, "14:19");
      await page.locator(".tl-tf", { hasText: "csv.mjs" }).first().click();
      const claude = page.locator(".tl-vsub .tl-seg button", { hasText: "Claude" });
      if ((await claude.count()) > 0) await claude.click();
      await page.locator(".tl-terr").waitFor();
    },
  ],
  ["a low window", "pro-now", () => {}, LOW],
  ["a narrow window", "pro-now", () => {}, NARROW],
  [
    "a narrow window with the tree",
    "pro-now",
    (page, language) => button(page, language, "time.files.list").click(),
    NARROW,
    ".tl-tree",
  ],
  [
    "a narrow window at an earlier moment",
    "pro-rewind",
    (page, l) => backTo(page, l, "14:19"),
    NARROW,
  ],
];
const LOOKS = [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
];
for (const [language, theme] of LOOKS)
  describe(`${language}, ${theme}`, { concurrency: 4 }, () => {
    for (const [name, scene, act, size, within = ".tl-bench"] of VIEWS)
      test(name, () =>
        withBench(
          harness,
          { scene, language, theme, ...(size && { size }) },
          async (view, page) => {
            await act(page, language);
            await pass(page, 500);
            await settled(view);
            const found = await measure(page, { within, quiet: QUIET });
            assert.deepEqual(
              found.filter((one) => !isKnown(one, theme)),
              [],
            );
          },
        ),
      );
  });
