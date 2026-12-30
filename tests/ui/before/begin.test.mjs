// A folder is opened and a task begun before any conversation called (docs/inside.md section 3,
// docs/desktop.md sections 11.9 and 12.10), on the canvas and on the timeline: from the buttons, with the
// keys and from the menu of the projects.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  askedFor,
  button,
  CHOSEN,
  dialog,
  field,
  FOLDER,
  projectOf,
  rest,
  SCREENS,
  TASK,
  windows,
} from "./open.mjs";

const inWindow = windows();
const chosen = { result: CHOSEN };
const closed = { result: null };
const nameOf = (page) => page.locator(".ui-title [aria-haspopup=menu]").first().innerText();

/** The same command from its button and with its keys. */
const WAYS = {
  folder: [
    ["the button", (page) => button(page, FOLDER).click()],
    ["Ctrl O", (page) => page.keyboard.press("Control+o")],
  ],
  task: [
    ["the button", (page) => button(page, TASK).click()],
    ["Ctrl N", (page) => page.keyboard.press("Control+n")],
  ],
};

for (const [screen, { shown }] of Object.entries(SCREENS))
  describe(screen, { concurrency: 4 }, () => {
    for (const [way, press] of WAYS.folder)
      test(`${way} asks for a folder, and its project is on screen`, () =>
        inWindow({ screen, project: false, folder: chosen }, async (view, page) => {
          await press(page);
          assert.equal(await askedFor(view), 1);
          await view.list();
          await page.locator(".ui-title [aria-haspopup=menu]").first().waitFor();
          assert.equal(await nameOf(page), "expense-cli");
          assert.equal(await projectOf(page), CHOSEN);
          // Nobody called there yet, and opening it began nothing.
          await page.locator(shown).waitFor();
          await button(page, FOLDER).waitFor({ state: "detached" });
          assert.equal(await dialog(page).count(), 0);
          for (const start of ["coderun.start", "session.start"])
            assert.deepEqual(await view.calls(start), []);
        }));

    for (const [way, press] of WAYS.task) {
      test(`${way} for a task without a project asks for the folder first, then for the task`, () =>
        inWindow(
          {
            ...{ screen, project: false, folder: chosen },
            answers: { "coderun.start": { result: { id: "run-new" } } },
          },
          async (view, page) => {
            await press(page);
            assert.equal(await askedFor(view), 1);
            // What is typed belongs to a project, so the window waits until the host told of it.
            await rest(page);
            assert.equal(await dialog(page).count(), 0);
            await view.list();
            await dialog(page).waitFor();
            await field(page).fill("Sort the list by date");
            await page.keyboard.press("Control+Enter");
            await dialog(page).waitFor({ state: "detached" });
            const [{ workspace, task }, ...more] = await view.calls("coderun.start");
            assert.deepEqual([workspace, task], [CHOSEN, "Sort the list by date"]);
            assert.deepEqual(more, []);
            // The sentence is true on both screens.
            const said = page.getByRole("status").filter({ hasText: "Work started" });
            assert.equal(
              await said.innerText(),
              "Work started. Its plan appears here when it arrives",
            );
          },
        ));

      test(`${way} for a task in a project opens its window at once`, () =>
        inWindow({ screen, folder: chosen }, async (view, page) => {
          await press(page);
          await dialog(page).waitFor();
          assert.deepEqual(await view.acts("folder"), []);
        }));
    }

    test("a folder window that is closed changes nothing", async () => {
      for (const [, press] of [...WAYS.folder, ...WAYS.task])
        await inWindow({ screen, project: false, folder: closed }, async (view, page) => {
          const before = await page.locator("#root").innerText();
          await press(page);
          assert.equal(await askedFor(view), 1);
          await rest(page);
          assert.equal(await page.locator("#root").innerText(), before);
          assert.equal(await projectOf(page), null);
          assert.equal(await dialog(page).count(), 0);
          // Also not later, when a project comes from somewhere else.
          await view.list();
          await page.locator(".ui-title [aria-haspopup=menu]").first().waitFor();
          assert.equal(await dialog(page).count(), 0);
        });
    });

    test("while the folder window is open another press opens no second one", () =>
      inWindow({ screen, project: false, folder: { never: true } }, async (view, page) => {
        await button(page, FOLDER).click();
        for (const [, press] of [...WAYS.folder, ...WAYS.task]) await press(page);
        await rest(page);
        assert.equal(await askedFor(view), 1);
        assert.equal(await dialog(page).count(), 0);
      }));

    test("a folder that cannot be opened says why, and the next press asks again", () =>
      inWindow(
        { screen, project: false, folder: { error: { message: "This folder cannot be read." } } },
        async (view, page) => {
          await button(page, TASK).click();
          await page
            .getByRole("region", { name: "Notice" })
            .getByText("This folder cannot be read.")
            .waitFor();
          assert.equal(await dialog(page).count(), 0);
          await view.answer("folder", chosen);
          await button(page, TASK).click();
          await view.list();
          await dialog(page).waitFor();
          assert.equal((await view.acts("folder")).length, 2);
        },
      ));

    test("the menu of a project nobody called has both", () =>
      inWindow({ screen }, async (_view, page) => {
        await page.locator(".ui-title [aria-haspopup=menu]").first().click();
        assert.ok(await page.getByRole("menuitem", { name: /^Open a folder/ }).isEnabled());
        await page.getByRole("menuitem", { name: /^New task/ }).click();
        await dialog(page).waitFor();
      }));

    test("while the host is away both are off", () =>
      inWindow({ screen, project: false, folder: chosen }, async (view, page) => {
        await view.send({ type: "host", host: { state: "away" } });
        for (const name of [FOLDER, TASK]) {
          await page.waitForFunction(
            (text) =>
              [...document.querySelectorAll(".tl-begin button")].some(
                (one) => one.textContent.startsWith(text) && one.disabled,
              ),
            name,
          );
        }
        await page.keyboard.press("Control+o");
        await page.keyboard.press("Control+n");
        await rest(page);
        assert.deepEqual(await view.acts("folder"), []);
        assert.equal(await dialog(page).count(), 0);
      }));
  });
