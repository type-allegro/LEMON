// The repository a folder does not have, made in the window of a new task (docs/inside.md section 7), on
// the canvas and on the timeline.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import {
  FOLDER,
  holdsFocus,
  MADE,
  NO_COPY,
  openTask,
  PAUSE,
  READY,
  refusing,
  tabTo,
} from "./places.ts";
import { REFUSED } from "./states.ts";
import { sent } from "./window.mjs";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const TASK = "Sort the list by date";
/** git does not know who the person is. */
const NOBODY = { ...FOLDER, name: null, email: null };
const card = (page) => page.locator('.start-task [data-git="init"]');
const words = (page) => page.getByRole("textbox", { name: "What should change?" });
const place = (page, name) => page.getByRole("radio", { name });
const make = (page) => card(page).getByRole("button", { name: "Make a repository here" });
const dialog = (page) => page.getByRole("dialog", { name: "New task" });

for (const mode of ["lite", "pro"]) {
  const inWindow = async (options, run) => {
    const view = await openTask(harness, mode, options);
    try {
      await run(view, view.page);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };

  describe(`a folder without a repository, ${mode}`, { concurrency: 3 }, () => {
    test("gets one in the window, by keys alone, and the task goes into a copy", () =>
      inWindow(
        { answers: { "coderun.start": { result: { id: "run-new" } } } },
        async (view, page) => {
          await page.keyboard.type(TASK);
          assert.ok(await place(page, "A copy").isDisabled());
          await card(page)
            .getByText(/LEMON runs/)
            .waitFor();
          assert.equal(await page.getByText("A copy needs a git repository").count(), 0);
          await view.answer(READY, { result: { ready: true } });
          const before = (await view.calls(READY)).length;
          await tabTo(page, '.start-task [data-git="init"] .git-buttons .kit-btn');
          await page.keyboard.press("Enter");
          await card(page)
            .getByText(/Made a repository/)
            .waitFor();
          const [first, ...more] = await sent(view, "git.init");
          assert.deepEqual(first.ignore, ["node_modules", "dist", ".env"]);
          assert.match(first.root, /expense-cli$/);
          assert.equal(more.length, 0);
          await page.waitForFunction(
            () => !document.querySelector(".start-task .ui-segment input:disabled"),
          );
          assert.equal((await view.calls(READY)).length, before + 1);
          // The card says what was made, holds the focus, and what was typed is still there.
          assert.ok(await holdsFocus(page, '.start-task [data-git="init"]'));
          assert.equal(await words(page).inputValue(), TASK);
          await place(page, "A copy").check({ force: true });
          // The next press is no second one of a double click.
          await page.waitForTimeout(PAUSE);
          await words(page).focus();
          await page.keyboard.press("Control+Enter");
          await dialog(page).waitFor({ state: "detached" });
          const [started] = await view.calls("coderun.start");
          assert.equal(started.task, TASK);
        },
      ));

    test("can be worked in as it is while the card is there", () =>
      inWindow({ answers: { "session.start": { result: { session: 9 } } } }, async (view, page) => {
        assert.ok(await place(page, "This folder").isChecked());
        await page.getByText("The agent changes the files of this folder directly").waitFor();
        await page.keyboard.type(TASK);
        await page.keyboard.press("Control+Enter");
        await dialog(page).waitFor({ state: "detached" });
        const [started] = await view.calls("session.start");
        assert.equal(started.prompt, TASK);
        assert.deepEqual(await view.calls("git.init"), []);
      }));

    test("without a name for a commit asks for it, and Escape leaves the field first", () =>
      inWindow({ answers: { "git.look": { result: NOBODY } } }, async (view, page) => {
        await page.keyboard.type(TASK);
        assert.ok(await make(page).isDisabled());
        await tabTo(page, '.start-task [data-git="init"] input:not([type="checkbox"])');
        await page.keyboard.type("One");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(100);
        assert.equal(await dialog(page).count(), 1);
        assert.ok(await holdsFocus(page, '.start-task [data-git="init"]'));
        assert.equal(await page.evaluate(() => document.activeElement?.nodeName), "DIV");
        // The person goes on where they left, with what they typed.
        await page.keyboard.press("Escape");
        await dialog(page).waitFor({ state: "detached" });
        assert.deepEqual(await view.calls("git.init"), []);
        await page.keyboard.press("Control+n");
        await dialog(page).waitFor();
        assert.equal(await words(page).inputValue(), TASK);
      }));

    test("says what git refused, and can be tried again", () =>
      inWindow({ answers: { "git.init": refusing(REFUSED.initFailed) } }, async (view, page) => {
        await page.keyboard.type(TASK);
        await make(page).click();
        await card(page).getByRole("alert").waitFor();
        assert.match(await card(page).getByRole("alert").innerText(), /Permission denied/);
        assert.equal(await words(page).inputValue(), TASK);
        await view.answer("git.init", MADE);
        await page.waitForTimeout(PAUSE);
        await make(page).click();
        await card(page)
          .getByText(/Made a repository/)
          .waitFor();
      }));
  });
}
