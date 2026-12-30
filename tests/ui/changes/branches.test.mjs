// The branches of a project in the changes of the timeline (docs/inside.md section 9.1,
// docs/canvas-timeline.md section 13): where they stand, and that an earlier moment has none.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { act, answersOf, LIST, openBranches } from "../git/branch-places.ts";
import { HERE, lookAt, openChanges, openSet, PAUSE, SLIM, tabTo } from "../git/places.ts";
import { focused, linesOf, listen, sent, settled } from "../git/window.mjs";
import { openHarness } from "../harness.ts";
import { time } from "../story/engine.ts";
import { chosen } from "../tabs/open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const TOPIC = "fix/keep-the-day";
const list = (page) => page.locator(LIST);
const row = (page, name) => list(page).getByRole("button", { name: new RegExp(`^${name}`) });
const inTab = async (state, options, run) => {
  const view = await openBranches(harness, state, options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};

describe("the branches in the changes", { concurrency: 4 }, () => {
  test("stand below the commit and the push, for the project on screen", () =>
    inTab("branches-many", {}, async (view, page) => {
      assert.equal(await list(page).locator(".git-list > li").count(), 5);
      const [git, own] = [
        await page.locator(".tl-git").boundingBox(),
        await list(page).boundingBox(),
      ];
      assert.ok(own.y >= git.y + git.height);
      assert.equal(Math.round(own.x), Math.round(git.x));
      assert.deepEqual((await view.calls("git.branches"))[0], { project: HERE });
      await list(page).getByText("An agent works here").first().waitFor();
    }));

  test("are the same whatever set is open, and the open preview stays open", () =>
    inTab("preview", {}, async (view, page) => {
      await openSet(view, "14:23");
      await act(view, "preview");
      await openSet(view, "14:24");
      await list(page).locator(".git-preview .git-rows").first().waitFor();
      assert.equal(await row(page, TOPIC).getAttribute("aria-expanded"), "true");
    }));

  test("are not there at an earlier moment, and are there again now", () =>
    inTab("branches", {}, async (view, page) => {
      await row(page, TOPIC).waitFor();
      await lookAt(view, time(36));
      assert.equal(await page.locator(".git").count(), 0);
      assert.equal(await list(page).count(), 0);
      const asked = (await view.calls("git.branches")).length;
      await chosen(view, { at: null });
      await row(page, TOPIC).waitFor();
      assert.equal((await view.calls("git.branches")).length, asked + 1);
    }));

  test("are applied by keys alone, and git is asked again for the push above them", () =>
    inTab("preview", {}, async (view, page) => {
      await tabTo(page, `${LIST} .git-row > button`);
      await page.keyboard.press("Enter");
      await list(page).locator(".git-preview .git-rows").first().waitFor();
      await tabTo(page, `${LIST} .kit-btn-dark`);
      assert.equal(await focused(page), "Apply to main");
      const heard = await listen(page);
      const before = (await view.calls("git.status")).length;
      await page.keyboard.press("Enter");
      await list(page).getByText("main moved forward by 3 commits").waitFor();
      await heard("main moved forward by 3 commits");
      await settled(view);
      assert.deepEqual(await sent(view, "branch.apply"), [
        { project: HERE, branch: TOPIC, digest: `d-${TOPIC}` },
      ]);
      assert.ok((await view.calls("git.status")).length > before);
    }));

  test("a conflict opens the window of a new task, and nothing starts by itself", () =>
    inTab("preview-conflict", {}, async (view, page) => {
      await act(view, "preview-conflict");
      await page.waitForTimeout(PAUSE);
      await list(page).getByRole("button", { name: "Start a task for it" }).click();
      const { dialog } = await view.page.evaluate(async () => {
        const { usePro } = await window.harness.app.pro();
        return JSON.parse(JSON.stringify({ dialog: usePro.getState().dialog }));
      });
      assert.equal(dialog.kind, "task");
      assert.match(dialog.words, /^Merge report\/one-zone into main /);
      await page.locator(".start-task textarea").first().waitFor();
      const asked = new Set((await view.log()).map(({ method }) => method));
      for (const method of ["app.start", "coderun.start", "branch.apply"])
        assert.ok(!asked.has(method), method);
    }));

  test("a day without a change has them below its line", async () => {
    const none = { "app.changes": { result: { sets: [], files: [] } } };
    await inTab("branches", { answers: none }, async (_view, page) => {
      await page.locator(`.tl-nothing > ${LIST}`).waitFor();
      await row(page, TOPIC).waitFor();
    });
  });

  test("a repository whose branches have nothing new has one quiet line", () =>
    inTab("branches-none", {}, async (_view, page) => {
      const lines = await linesOf(list(page));
      assert.deepEqual(lines, ["No branch to apply to main.", "Fetched 14:02", "Fetch"]);
    }));

  test("a folder that is no repository has nothing of them", async () => {
    const view = await openChanges(harness, { answers: answersOf("branches-no-repository") });
    try {
      await settled(view);
      assert.equal(await list(view.page).isVisible(), false);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  });

  for (const language of ["en", "ko"])
    test(`nothing goes over the edge of the narrowest window: ${language}`, () =>
      inTab("preview-merge", { language, size: SLIM }, async (view, page) => {
        await act(view, "preview-merge");
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        assert.ok(wide <= SLIM.width, `${wide} px`);
        const out = await list(page)
          .locator("button, .ui-field, .git-rows")
          .evaluateAll((all) =>
            all.flatMap((one) => {
              const { left, right } = one.getBoundingClientRect();
              return left < 0 || right > innerWidth ? [one.textContent] : [];
            }),
          );
        assert.deepEqual(out, []);
      }));
});
