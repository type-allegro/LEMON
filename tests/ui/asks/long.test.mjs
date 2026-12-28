// However long a request is, its card stays within the panel, scrolls inside, and its buttons are in
// view, from the narrow window to one at 200 % (docs/desktop.md section 15.3). In a low panel the card
// scrolls with the panel, and the buttons are in view all the same (11.8).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { LONG } from "./long.ts";
import { openAsks } from "./page.ts";
import { PREVIEW } from "./table.ts";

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
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    const panel = box(".asks");
    const card = box(".asks-card");
    const list = document.querySelector(".asks");
    if (list.scrollWidth > list.clientWidth) wrong.push("the panel is wider than it is");
    const body = document.querySelector(".asks-body");
    if (body.scrollWidth > body.clientWidth) wrong.push(`the body is ${body.scrollWidth} wide`);
    const buttons = document.querySelector(".asks-foot > .ui-buttons");
    const isLow = getComputedStyle(body).overflowY === "visible";
    if (isLow && panel.height > 305) wrong.push(`${panel.height} is not low`);
    if (!isLow && card.bottom > panel.bottom + 1)
      wrong.push(`the card ends ${card.bottom - panel.bottom} too low`);
    const end = buttons && isLow ? buttons.getBoundingClientRect().top : panel.bottom;
    const seen =
      Math.min(end, box(".asks-body").bottom) - Math.max(panel.top, box(".asks-body").top);
    if (seen < 40) wrong.push(`only ${seen} of the body is left`);
    // In a low panel what is typed in comes into view with the focus.
    const fields = isLow ? ":focus" : "textarea";
    for (const one of document.querySelectorAll(`.asks-foot :is(.ui-buttons button, ${fields})`)) {
      const { left, right, top, bottom } = one.getBoundingClientRect();
      const low = one.closest(".ui-buttons") ? panel.bottom : end;
      if (top < panel.top || bottom > low || left < panel.left || right > panel.right)
        wrong.push(`${one.textContent || "a field"} is not in view`);
    }
    if (document.documentElement.scrollWidth > innerWidth)
      wrong.push("the window is wider than it is");
    return wrong;
  });

for (const [where, options] of Object.entries(WINDOWS))
  describe(where, { concurrency: 4 }, () => {
    for (const mode of ["lite", "pro"])
      for (const [what, change] of Object.entries(LONG))
        test(`${what} (${mode})`, async () => {
          const view = await openAsks(harness, {
            address: `${mode}:ask`,
            answers: PREVIEW,
            change,
            ...options,
          });
          const { page } = view;
          try {
            await page.locator(".asks-card").waitFor();
            assert.deepEqual(await problemsOf(page), []);
            const deny = page
              .locator(".asks-foot")
              .getByRole("button", { name: /^(Deny|Ask for)/ });
            if ((await deny.count()) > 0) {
              // The field for the reason, with much in it, leaves the buttons in view too.
              await deny.click();
              await page.getByRole("textbox").fill("A long reason. ".repeat(60));
              assert.deepEqual(await problemsOf(page), []);
            }
            // What scrolls can be reached with the keyboard: a low panel from its buttons.
            const body = page.locator(".asks-body[data-scrolls]");
            if ((await body.count()) > 0) assert.equal(await body.getAttribute("tabindex"), "0");
            const list = page.locator(".asks");
            const last = page.locator(".asks-foot button").last();
            if (await list.evaluate((one) => one.clientHeight <= 305 && one.scrollHeight > 420)) {
              await list.evaluate((one) => (one.scrollTop = 0));
              await last.focus();
              await last.press("PageDown");
              await page.waitForFunction(() => document.querySelector(".asks").scrollTop > 60);
            }
            assert.deepEqual(view.problems, []);
          } finally {
            await view.close();
          }
        });
  });
