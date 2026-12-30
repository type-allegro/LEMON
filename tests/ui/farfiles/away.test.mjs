// A paired computer that is not connected (docs/canvas-timeline.md section 15.3): what was read of it
// stays without colour, nothing of it can be pressed, and what was typed waits until it is back.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { fileAsk, IMPORT, TEXTS } from "./far.ts";
import {
  askedThere,
  button,
  choose,
  openFile,
  readThere,
  setAt,
  setAway,
  withFar,
} from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const AT_ONCE = { concurrency: 4 };
const inTab = (options, run) => withFar(harness, { scene: "pro-changes", ...options }, run);
const field = (page) => page.locator("textarea");
const DO = "Undo only this change on nas";
const filterOf = (locator) => locator.evaluate((one) => getComputedStyle(one).filter);

describe("while it is away", AT_ONCE, () => {
  test("its sets and their lines stay without colour, and no undo can be pressed", () =>
    inTab({}, async (view, page) => {
      await choose(view, "14:12");
      const lines = await page.locator(".tl-code-lines").innerText();
      const asked = (await askedThere(view, "revert.apply")).length;
      await setAway(view, true);
      assert.equal(await setAt(page, "14:12").count(), 1);
      assert.equal(await filterOf(setAt(page, "14:12")), "grayscale(1)");
      assert.equal(await filterOf(setAt(page, "14:23")), "none");
      assert.equal(await page.locator(".tl-code-lines").innerText(), lines);
      assert.equal(await filterOf(page.locator(".tl-detail")), "grayscale(1)");
      assert.equal(await button(page, DO).isDisabled(), true);
      assert.equal(await page.locator(".tl-code-open").isDisabled(), true);
      const note = page.locator(".tl-undo-note").last();
      assert.match(await note.innerText(), /You cannot undo while nas is not connected/);
      assert.equal(await page.locator(".tl-undo-refused, .tl-far-missing").count(), 0);
      assert.equal((await askedThere(view, "revert.apply")).length, asked);
      // Those of this computer are as they were.
      await choose(view, "14:23");
      assert.equal(await filterOf(page.locator(".tl-detail")), "none");
      assert.equal(await button(page, "Undo only this change").isEnabled(), true);
    }));

  test("the undo is there again when it is back", () =>
    inTab({}, async (view, page) => {
      await choose(view, "14:12");
      await setAway(view, true);
      await setAway(view, false);
      assert.equal(await button(page, DO).isEnabled(), true);
      assert.equal(await filterOf(page.locator(".tl-detail")), "none");
    }));

  test("a set that was not opened before says why its files are not there, and has them later", () =>
    inTab({}, async (view, page) => {
      await setAway(view, true);
      await choose(view, "14:12");
      assert.match(await page.locator(".tl-code").innerText(), /nas is not connected now\./);
      await setAway(view, false);
      await page.locator(".tl-code").getByText("one row for each payment").waitFor();
    }));

  test("a file there can be read on and not edited", () =>
    inTab({}, async (view, page) => {
      await openFile(view, "14:12");
      await setAway(view, true);
      assert.match(await page.locator(".tl-vcode").innerText(), /one row for each payment/);
      assert.equal(await filterOf(page.locator(".tl-vcode")), "grayscale(1)");
      assert.equal(await button(page, "Edit").isDisabled(), true);
      await page.keyboard.press("Control+e");
      assert.equal(await field(page).count(), 0);
      assert.match(await page.locator(".tl-vask").innerText(), /nas is not connected now/);
      await setAway(view, false);
      assert.equal(await button(page, "Edit").isEnabled(), true);
      assert.equal(await page.locator(".tl-vask").count(), 0);
    }));

  test("what was typed stays, is not saved, and can be saved when it is back", () =>
    inTab({}, async (view, page) => {
      await openFile(view, "14:12");
      await button(page, "Edit").click();
      const { after: text } = TEXTS[IMPORT];
      const mine = `${text}// mine\n`;
      await field(page).fill(mine);
      await setAway(view, true);
      const line = page.locator(".tl-vask");
      assert.equal(
        (await line.innerText()).trim(),
        "nas is not connected. You can save when it is connected again.",
      );
      assert.equal(await button(page, "Save").isDisabled(), true);
      await page.keyboard.press("Control+s");
      assert.equal((await askedThere(view, "file.write")).length, 0);
      assert.equal(await field(page).inputValue(), mine);
      // Another tab and back: it is still there.
      await setAway(view, false);
      assert.equal(await line.count(), 0);
      assert.equal(await field(page).inputValue(), mine);
      await button(page, "Save").click();
      await field(page).waitFor({ state: "detached" });
      assert.equal(await readThere(view, fileAsk(IMPORT)), mine);
    }));
});
