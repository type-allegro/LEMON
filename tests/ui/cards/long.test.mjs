// However long a request is, its card stays as wide as the panel, and its buttons are in view while the
// panel scrolls, from the narrow window to one at 200 % (docs/desktop.md section 15.3).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { LONG } from "../asks/long.ts";
import { PREVIEW } from "../asks/table.ts";
import { STILL } from "./open.ts";
import { openCards } from "./page.ts";
import { MODES, openOf, SCREENS } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const WINDOWS = {
  "a window of 1440×900": { size: { width: 1440, height: 900 } },
  "the narrow window": { size: { width: 480, height: 640 } },
  "a window at 200 %": { size: { width: 1440, height: 900 }, zoom: 2 },
};

/** What is wrong with the card on screen, in words. */
const problemsOf = (page) =>
  page.evaluate(() => {
    const wrong = [];
    const panel = document.querySelector(".page-side");
    const view = panel.getBoundingClientRect();
    if (panel.scrollWidth > panel.clientWidth) wrong.push("the panel is wider than it is");
    if (document.documentElement.scrollWidth > innerWidth)
      wrong.push("the window is wider than it is");
    const card = document.querySelector(".cd-card");
    const { left, right } = card.getBoundingClientRect();
    for (const one of card.querySelectorAll("*")) {
      // What scrolls to the side has its own box.
      if (one.closest(".cd-diff > div > *, .cd-text pre > *, .ui-unseen")) continue;
      const box = one.getBoundingClientRect();
      if (box.width > 0 && (box.left < left - 1 || box.right > right + 1))
        wrong.push(`${one.tagName} ${one.className} leaves the card`);
    }
    const low = document.elementFromPoint((left + right) / 2, view.bottom - 5);
    if (low && low !== card && card.contains(low) && !low.closest(".cd-end"))
      wrong.push("something of the card is seen below its buttons");
    const end = card.querySelector(".cd-end").getBoundingClientRect();
    const seen =
      Math.min(end.top, view.bottom) - Math.max(view.top, card.getBoundingClientRect().top);
    // A low card has only its title there.
    if (seen < Math.min(40, card.offsetHeight - end.height - 1))
      wrong.push(`only ${seen} of the card is left above its buttons`);
    for (const one of card.querySelectorAll(".cd-answers button, :focus:is(textarea, input)")) {
      const box = one.getBoundingClientRect();
      const floor = one.closest(".cd-answers") ? view.bottom : end.top;
      if (box.top < view.top - 1 || box.bottom > floor + 1)
        wrong.push(`${one.textContent || "a field"} is not in view`);
    }
    return wrong;
  });

for (const [where, options] of Object.entries(WINDOWS))
  describe(where, { concurrency: 3 }, () => {
    for (const screen of [...SCREENS, "one", "low", "tight-low", "tight-lowest"])
      for (const [what, change] of Object.entries(LONG))
        test(`${what} (${screen})`, async () => {
          const view = await openCards(harness, {
            address: `${MODES[screen]}:ask`,
            hash: openOf({ view: "ask" }, screen).hash,
            answers: PREVIEW,
            change,
            ...options,
          });
          const { page } = view;
          try {
            const card = page.locator(".cd-card").first();
            await card.waitFor();
            await page.waitForTimeout(STILL);
            assert.deepEqual(await problemsOf(page), []);
            // Scrolled to the middle the buttons are there too.
            await page.evaluate(() => {
              const panel = document.querySelector(".page-side");
              const below =
                document.querySelector(".cd-card").getBoundingClientRect().bottom -
                panel.getBoundingClientRect().bottom;
              panel.scrollTop = Math.max(0, below) / 2;
            });
            assert.deepEqual(await problemsOf(page), []);
            const deny = card.getByRole("button", { name: /^(Deny|Send back)/ });
            if ((await deny.count()) > 0) {
              // The field for the reason, with much in it, leaves the buttons in view too.
              await deny.first().click();
              const field = page.getByRole("textbox");
              await field.fill("A long reason. ".repeat(60));
              await field.press("End");
              await page.keyboard.type("!");
              assert.deepEqual(await problemsOf(page), []);
            }
            assert.deepEqual(view.problems, []);
          } finally {
            await view.close();
          }
        });
  });
