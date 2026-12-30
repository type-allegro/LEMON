// The commit and the push after an approval (docs/inside.md section 7, docs/canvas-timeline.md section
// 13), in the place of the request: the card of the canvas and the bar of the timeline.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { TEXT_END } from "../keys.ts";
import {
  AFTER,
  ahead,
  approve,
  COMMIT,
  HERE,
  holdsFocus,
  NO_REMOTE,
  PAUSE,
  refusing,
  says,
  SCREENS,
  settled,
  tabTo,
} from "./places.ts";
import { REFUSED } from "./states.ts";
import { focused, sent, told } from "./window.mjs";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const MADE = COMMIT.slice(0, 7);
/** The name of the plan in the scene, as the words over the request have it. */
const TITLE = "0.4";

for (const [name, screen] of Object.entries(SCREENS)) {
  const place = AFTER[name];
  const box = (page) => page.locator(`${place} [data-git="commit"]`);
  const field = (page) => box(page).getByRole("textbox", { name: "Commit message" });
  const button = (page, label) => page.locator(place).getByRole("button", { name: label });
  const commit = (page) => button(page, /^Commit$/);
  const push = (page) => button(page, /^Push \d/);
  /** Approves the result, and expects no error of the page at the end. */
  const inPlace = async (options, run) => {
    const { view, files } = await approve(harness, screen, options);
    try {
      await run(view, view.page, files);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };

  describe(`after an approval, ${name}`, { concurrency: 3 }, () => {
    test("the files that were applied are committed and pushed, by keys alone", () =>
      inPlace({}, async (view, page, files) => {
        // The focus went to what stands where the request was, and Tab goes on from there.
        assert.ok(await holdsFocus(page, place));
        assert.equal(await field(page).inputValue(), TITLE);
        assert.equal(await push(page).count(), 0);
        await tabTo(page, `${place} textarea`);
        await page.keyboard.press(TEXT_END);
        await page.keyboard.type(" of the reports");
        await page.keyboard.press("Control+Enter");
        await told(page, `Committed as ${MADE}`);
        assert.deepEqual(await sent(view, "git.commit"), [
          { project: HERE, message: `${TITLE} of the reports`, files },
        ]);
        await settled(view);
        // One field, one commit and one way to push it.
        assert.equal(await field(page).count(), 0);
        assert.equal(await page.locator(`${place} [data-git="push"]`).count(), 1);
        assert.ok(await holdsFocus(page, place));
        await tabTo(page, `${place} .git-long`);
        assert.equal(await focused(page), "Push 1 commit to origin/main");
        await page.waitForTimeout(PAUSE);
        await page.keyboard.press("Enter");
        await page.locator(`${place} .git-ask`).waitFor();
        await page.waitForTimeout(PAUSE);
        await page.keyboard.press("Tab");
        assert.equal(await focused(page), "Push");
        await page.keyboard.press("Enter");
        await page.locator(place).getByText("Pushed to origin/main").waitFor();
        assert.deepEqual(await sent(view, "git.push"), [{ project: HERE }]);
        assert.ok(await holdsFocus(page, place));
      }));

    test("the way to undo stays, and nothing says any more that there is no commit", () =>
      inPlace({}, async (_view, page) => {
        const text = await page.locator(place).innerText();
        assert.doesNotMatch(text, /no commit/i);
        if (name === "canvas") assert.match(text, /To undo, pick it under Changes in Pro\./);
        else await button(page, "See changes").waitFor();
      }));

    test("a result that was applied in part commits only the files that were applied", () =>
      inPlace({ files: (all) => all.slice(0, 2) }, async (view, page, files) => {
        assert.equal(files.length, 2);
        await box(page).getByRole("button", { name: "2 files" }).waitFor();
        await commit(page).click();
        await box(page).getByText(MADE).waitFor();
        assert.deepEqual(
          (await sent(view, "git.commit")).map((one) => one.files),
          [files],
        );
      }));

    test("asks git only about the files that were applied, never about those of the request", () =>
      inPlace({ files: (all) => all.slice(0, 1) }, async (view, page, files) => {
        await field(page).waitFor();
        const asked = (await view.calls("git.status")).filter((one) => one.files.length > 0);
        assert.ok(asked.length > 0);
        for (const one of asked) assert.deepEqual([one.project, one.files], [HERE, files]);
      }));

    test("with nothing to commit there is no field, and what was committed can be pushed", () =>
      inPlace({ answers: says(ahead(2)) }, async (_view, page) => {
        await box(page).getByText("No changes to commit").waitFor();
        assert.equal(await field(page).count(), 0);
        await push(page).waitFor();
        assert.equal(await push(page).getAttribute("aria-label"), "Push 2 commits to origin/main");
      }));

    test("with nothing to commit and nothing to push there is no button of git", () =>
      inPlace({ answers: says({}) }, async (_view, page) => {
        await box(page).getByText("No changes to commit").waitFor();
        assert.equal(await box(page).getByRole("button").count(), 0);
        assert.doesNotMatch(await box(page).innerText(), /push/i);
      }));

    test("a commit that is refused says why, keeps the message and can be made again", () =>
      inPlace({ answers: { "git.commit": refusing(REFUSED.hook) } }, async (view, page) => {
        await field(page).fill("Read dates day first");
        await commit(page).click();
        const alert = page.locator(place).getByRole("alert");
        await alert.waitFor();
        assert.match(await alert.innerText(), /^A hook of this repository stopped the commit:/);
        assert.equal(await field(page).inputValue(), "Read dates day first");
        await page.evaluate(() => delete window.harness.answers["git.commit"]);
        await page.waitForTimeout(PAUSE);
        await commit(page).click();
        await box(page).getByText(MADE).waitFor();
        assert.equal(await alert.count(), 0);
      }));

    test("a push that is refused says why below the commit, and can be tried again", () =>
      inPlace({ answers: { "git.push": refusing(REFUSED.denied) } }, async (_view, page) => {
        await commit(page).click();
        await push(page).click();
        await page.waitForTimeout(PAUSE);
        await button(page, /^Push$/).click();
        const alert = page.locator(place).getByRole("alert");
        await alert.waitFor();
        assert.match(await alert.innerText(), /^origin did not accept the push:/);
        await box(page).getByText(MADE).waitFor();
        await push(page).waitFor();
      }));

    test("without a remote one line says so after the commit, and nothing before it", () => {
      const files = [{ path: "README.md", status: "modified" }];
      return inPlace({ answers: says({ ...NO_REMOTE, files }) }, async (_view, page) => {
        await field(page).waitFor();
        assert.doesNotMatch(await page.locator(place).innerText(), /remote/);
        await commit(page).click();
        await box(page).getByText(MADE).waitFor();
        const text = await page.locator(place).innerText();
        assert.equal(text.match(/no remote/g)?.length, 1, text);
        assert.equal(await push(page).count(), 0);
      });
    });

    test("Escape leaves the field, and the next one the page", () =>
      inPlace({}, async (_view, page) => {
        await field(page).focus();
        await page.keyboard.type("Read");
        await page.keyboard.press("Escape");
        assert.equal(await page.evaluate(() => document.activeElement?.nodeName), "DIV");
        assert.ok(await holdsFocus(page, place));
        assert.equal(await page.locator(screen.view).count(), 1);
        await page.keyboard.press("Escape");
        await page.locator(screen.view).waitFor({ state: "detached" });
      }));
  });
}
