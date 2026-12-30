// The commit of a set and the push of the branch in the changes of the timeline (docs/inside.md section
// 7, docs/canvas-timeline.md section 13).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { time } from "../story/engine.ts";
import {
  ahead,
  chosen,
  COMMIT,
  HERE,
  holdsFocus,
  lookAt,
  openChanges,
  openSet,
  PAUSE,
  refusing,
  says,
  settled,
  tabTo,
} from "./places.ts";
import { REFUSED } from "./states.ts";
import { focused, sent, told } from "./window.mjs";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const MADE = COMMIT.slice(0, 7);
/** The change of Codex that the reference shows, another one, and that of the person. */
const [CODEX, EARLIER, OWN] = ["14:23", "14:24", "11:15"];
const PLACE = ".tl-git";
const box = (page) => page.locator(`${PLACE} [data-git="commit"]`);
const field = (page) => box(page).getByRole("textbox", { name: "Commit message" });
const button = (page, name) => page.locator(PLACE).getByRole("button", { name });
const commit = (page) => button(page, /^Commit$/);
const push = (page) => button(page, /^Push \d/);
/** Opens the tab, and expects no error of the page at the end. */
const inTab = async (options, run) => {
  const view = await openChanges(harness, options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
/** The names of the sets as the list of a narrow window has them. */
const nameOf = (page, when) =>
  page.locator(`.tl-bar[aria-label^="${when} "]`).first().getAttribute("aria-label");

describe("the changes of the day", { concurrency: 4 }, () => {
  test("a set is committed under the title of its task and pushed, by keys alone", () =>
    inTab({}, async (view, page) => {
      const { files } = await openSet(view, CODEX);
      const title = await field(page).inputValue();
      assert.ok((await nameOf(page, CODEX)).includes(title), title);
      await tabTo(page, `${PLACE} textarea`);
      await page.keyboard.press("Control+Enter");
      await told(page, `Committed as ${MADE}`);
      assert.deepEqual(await sent(view, "git.commit"), [{ project: HERE, message: title, files }]);
      await settled(view);
      assert.equal(await field(page).count(), 0);
      assert.equal(await page.locator(`${PLACE} [data-git="push"]`).count(), 1);
      assert.ok(await holdsFocus(page, PLACE));
      await tabTo(page, `${PLACE} .git-long`);
      assert.equal(await focused(page), "Push 1 commit to origin/main");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(PAUSE);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await page.locator(PLACE).getByText("Pushed to origin/main").waitFor();
      assert.equal((await sent(view, "git.push")).length, 1);
    }));

  test("each set has its own message, and one that is committed shows its commit", () =>
    inTab({}, async (view, page) => {
      await openSet(view, CODEX);
      const title = await field(page).inputValue();
      await commit(page).click();
      await box(page).getByText(MADE).waitFor();
      await openSet(view, EARLIER);
      const other = await field(page).inputValue();
      assert.notEqual(other, title);
      await field(page).fill(`${other} once`);
      // The branch can be pushed whatever set is open.
      await push(page).waitFor();
      await openSet(view, CODEX);
      await box(page).getByText(MADE).waitFor();
      assert.equal(await field(page).count(), 0);
      await openSet(view, EARLIER);
      assert.equal(await field(page).inputValue(), `${other} once`);
    }));

  test("the person's own changes begin with an empty message", () =>
    inTab({}, async (view, page) => {
      const { task, files } = await openSet(view, OWN);
      assert.equal(task, "own");
      assert.equal(await field(page).inputValue(), "");
      assert.ok(await commit(page).isDisabled());
      await field(page).fill("Write the day first");
      await commit(page).click();
      await box(page).getByText(MADE).waitFor();
      assert.deepEqual(await sent(view, "git.commit"), [
        { project: HERE, message: "Write the day first", files },
      ]);
    }));

  test("an agent that writes a committed file again brings the field back", () =>
    inTab({}, async (view, page) => {
      const { files } = await openSet(view, CODEX);
      await commit(page).click();
      await box(page).getByText(MADE).waitFor();
      await settled(view);
      assert.equal(await field(page).count(), 0);
      const edit = await page.evaluate(async (project) => {
        const params = { project, limit: 5000 };
        const { events } = (await window.madeHost("app.events", params)).result;
        return events.findLast(({ kind }) => kind === "edit");
      }, HERE);
      await view.happen([{ ...edit, id: 90_001, files: [files[0]] }]);
      await field(page).waitFor();
      const again = box(page).locator(".git-foot");
      await again.getByRole("button", { name: "1 file", exact: true }).waitFor();
    }));

  test("an earlier moment has neither a commit nor a push", () =>
    inTab({ answers: says(ahead(2)) }, async (view, page) => {
      await push(page).waitFor();
      await lookAt(view, time(36));
      assert.equal(await page.locator(".git").count(), 0);
      await chosen(view, { at: null });
      await push(page).waitFor();
    }));

  test("with nothing to commit there is no field, and without anything to push no button", () =>
    inTab({ answers: says({}) }, async (_view, page) => {
      await box(page).getByText("No changes to commit").waitFor();
      assert.equal(await page.locator(PLACE).getByRole("button").count(), 0);
    }));

  test("a day without a change still pushes what is committed", () =>
    inTab(
      {
        answers: { "app.changes": { result: { sets: [], files: [] } }, ...says(ahead(2)) },
      },
      async (_view, page) => {
        assert.equal(await box(page).count(), 0);
        await push(page).waitFor();
      },
    ));

  test("a commit and a push that are refused say why in their place", () =>
    inTab(
      {
        answers: {
          "git.commit": refusing(REFUSED.hook),
          "git.push": refusing(REFUSED.denied),
        },
      },
      async (view, page) => {
        await openSet(view, CODEX);
        await commit(page).click();
        const alert = page.locator(PLACE).getByRole("alert");
        await alert.waitFor();
        assert.match(await alert.innerText(), /^A hook of this repository stopped the commit:/);
        await page.evaluate(() => delete window.harness.answers["git.commit"]);
        await page.waitForTimeout(PAUSE);
        await commit(page).click();
        await push(page).click();
        await page.waitForTimeout(PAUSE);
        await button(page, /^Push$/).click();
        await alert.waitFor();
        assert.match(await alert.innerText(), /^origin did not accept the push:/);
      },
    ));

  test("Escape leaves the field and nothing else", () =>
    inTab({}, async (_view, page) => {
      await field(page).focus();
      await page.keyboard.press("Escape");
      assert.ok(await holdsFocus(page, PLACE));
      assert.equal(await page.evaluate(() => document.activeElement?.nodeName), "DIV");
      assert.equal(await page.locator(".tl-detail").count(), 1);
    }));
});
