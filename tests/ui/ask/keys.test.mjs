// The view of a request with the keyboard alone and for a screen reader, and when nothing can be
// answered: at an earlier moment and while the host is away.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { button, choose, field, isGone, isThere, root, row, STILL, withAsk } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (options, run) => withAsk(harness, options, run);
const isFocused = (locator) => locator.evaluate((one) => one === document.activeElement);
const MINUTE = 60_000;

describe("with the keyboard", { concurrency: 5 }, () => {
  for (const width of [1440, 900, 600])
    test(`Tab goes through the answers in the order they are read (${width} px)`, () =>
      open({ size: { width, height: 900 } }, async (_view, page) => {
        await root(page).focus();
        const names = [];
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press("Tab");
          names.push(
            await page.evaluate(() => {
              const at = document.activeElement;
              const isIn = at.closest(".tl-ask") !== null;
              return isIn && (at.getAttribute("aria-label") ?? at.firstChild?.textContent?.trim());
            }),
          );
        }
        const from = names.indexOf("Allow once");
        assert.deepEqual(names.slice(from, from + 4), [
          "Allow once",
          "Always allow",
          "Deny",
          "Reason for denying",
        ]);
        // No piece takes the focus: only the button that copies the command is before the answers.
        assert.equal(names.slice(0, from).length, 1);
      }));

  test("Escape goes back from the rules first, and then leaves the view", () =>
    open({}, async (view, page) => {
      await button(page, "Always allow").press("Enter");
      // The focus is not on the button that allows for good.
      assert.ok(await isFocused(button(page, "Back")));
      await page.keyboard.press("Alt+a");
      await page.keyboard.press("Escape");
      assert.ok(await isFocused(button(page, "Always allow")));
      assert.equal(await root(page).getByRole("radio").count(), 0);
      assert.ok(await isThere(page));
      await page.keyboard.press("Escape");
      await isGone(page);
      assert.equal((await view.calls("approval.decide")).length, 0);
    }));

  test("Back does the same as Escape", () =>
    open({}, async (_view, page) => {
      await button(page, "Always allow").click();
      await button(page, "Back").click();
      assert.ok(await isFocused(button(page, "Always allow")));
      assert.ok(await button(page, "Allow once").isEnabled());
    }));

  test("Escape leaves the field first, and the words stay for the next time", () =>
    open({}, async (_view, page) => {
      await page.keyboard.press("Alt+d");
      await page.keyboard.type("Not now");
      await page.keyboard.press("Escape");
      assert.ok(await isThere(page));
      assert.ok(!(await isFocused(field(page))));
      assert.equal(await field(page).inputValue(), "Not now");
      await page.keyboard.press("Escape");
      await isGone(page);
      await choose(page, { page: "ask" });
      assert.equal(await field(page).inputValue(), "Not now");
    }));

  test("the letters A and D are written into the field", () =>
    open({}, async (view, page) => {
      await field(page).press("a");
      await field(page).press("d");
      assert.equal(await field(page).inputValue(), "ad");
      assert.equal((await view.calls("approval.decide")).length, 0);
    }));

  test("the way back is in the bar", () =>
    open({}, async (view, page) => {
      await button(page, "Back to workbench").click();
      await isGone(page);
      assert.equal((await view.calls("approval.decide")).length, 0);
    }));
});

describe("for a screen reader", () => {
  test("the view, its rows, the pieces, the buttons and the field say what they are", () =>
    open({}, async (_view, page) => {
      await page
        .getByRole("region", { name: "How your answer changes the time", exact: true })
        .waitFor();
      for (const name of ["If you allow", "If you deny"]) {
        assert.equal(await row(page, name).count(), 1);
        const pieces = await row(page, name).getByRole("img").all();
        for (const one of pieces) {
          const words = await one.getAttribute("aria-label");
          if (words) assert.match(words, /.+, \d\d:\d\d ~ \d\d:\d\d$/);
        }
      }
      assert.equal(await button(page, "Allow once").getAttribute("aria-keyshortcuts"), "Alt+A");
      assert.equal(await button(page, "Deny").getAttribute("aria-keyshortcuts"), "Alt+D");
      assert.equal(await field(page).count(), 1);
    }));

  test("nothing moves with reduced motion", () =>
    open({}, async (_view, page) => {
      const moving = await page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((one) => one.effect?.target?.closest(".tl-ask") && one.playState === "running")
            .length,
      );
      assert.equal(moving, 0);
    }));
});

/** No button and no key answers, and nothing is expected. */
async function nothingAnswers(view, page) {
  for (const name of ["Allow once", "Always allow", "Deny"]) {
    const one = button(page, name);
    assert.ok(await one.isDisabled(), name);
    await one.dispatchEvent("click");
  }
  assert.ok(await field(page).isDisabled());
  await page.keyboard.press("Alt+a");
  await page.keyboard.press("Alt+d");
  assert.equal(await page.locator('.tl-ask [data-look="ahead"], .tl-ask-end').count(), 0);
  assert.equal((await view.calls("approval.decide")).length, 0);
  assert.ok(await isThere(page));
}

/** What is to come is there again, and the answers count once they have stood still at their place. */
async function answersAgain(page) {
  await page.locator('.tl-ask [data-look="ahead"]').first().waitFor();
  await page.waitForTimeout(STILL);
  for (const name of ["Allow once", "Always allow", "Deny"])
    assert.ok(await button(page, name).isEnabled(), name);
  assert.ok(await field(page).isEnabled());
}

describe("nothing can be answered", { concurrency: 4 }, () => {
  for (const width of [1440, 600]) {
    test(`at an earlier moment, and back at now it can (${width} px)`, () =>
      open({ size: { width, height: 900 } }, async (view, page) => {
        const now = await page.evaluate(() => Date.now());
        await choose(page, { at: now - MINUTE });
        await root(page)
          .getByText("You are viewing an earlier time. Go back to now to answer")
          .waitFor();
        await nothingAnswers(view, page);
        await button(page, "Back to now").click();
        await answersAgain(page);
      }));

    test(`while the host is away, and the last state stays (${width} px)`, () =>
      open({ size: { width, height: 900 } }, async (view, page) => {
        await view.send({ type: "host", host: { state: "away" } });
        await root(page).getByText("No updates since 14:31").waitFor();
        await root(page).getByText("You cannot answer here until it reconnects.").waitFor();
        await nothingAnswers(view, page);
        await root(page).getByRole("heading", { name: "Install date-fns?" }).waitFor();
        // The scale ends with the last thing that was heard.
        if (width >= 720) {
          const line = await page.locator(".tl-ask-now").boundingBox();
          assert.ok(Math.abs(line.x - (width - 24)) <= 1, `The line of now is at ${line.x}`);
        }
        await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
        await answersAgain(page);
      }));
  }

  test("the rules close with the host, and what was written stays", () =>
    open({}, async (view, page) => {
      await field(page).fill("Not now");
      await button(page, "Always allow").click();
      await view.send({ type: "host", host: { state: "away" } });
      await root(page).getByText("No updates since 14:31").waitFor();
      assert.equal(await root(page).getByRole("radio").count(), 0);
      assert.equal(await field(page).inputValue(), "Not now");
    }));
});
