// Work that begins in the app, from the timeline and the canvas (SPEC.md chapter 5 of the reference,
// docs/desktop.md sections 5.8 and 12.10): the menu of the projects and the keys open the window of a
// new task and the folder of another project, as on the workbench. The window itself has its tests in
// tests/ui/start/.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { HERE, settled, withBench } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const done = (result) => ({ result });
const NEW = { lite: "canvas", pro: "timeline" };
const open = (options, run) =>
  withBench(harness, { scene: "pro-now", language: "en", ...options }, run);
const dialog = (page) => page.getByRole("dialog", { name: "New task" });
const field = (page) => page.getByRole("textbox", { name: "What should change?" });
const menu = async (page) => {
  await page.locator(".ui-title [aria-haspopup=menu]").first().click();
  await page.getByRole("menu").waitFor();
};
const shown = (page) =>
  page.evaluate(async () => (await window.harness.app.view()).useView.getState().project);

describe("a new task", { concurrency: 4 }, () => {
  test("is started from the menu of the projects, once, and the timeline says so", () =>
    open({ answers: { "coderun.start": done({ id: "run-new" }) } }, async (view, page) => {
      await menu(page);
      await page.getByRole("menuitem", { name: /^New task/ }).click();
      await field(page).fill("Sort the list by date");
      await page.getByRole("button", { name: "Start", exact: true }).dblclick();
      await dialog(page).waitFor({ state: "detached" });
      const calls = await view.calls("coderun.start");
      assert.equal(calls.length, 1);
      const { command, ...params } = calls[0];
      assert.equal(typeof command, "string");
      assert.deepEqual(params, {
        ...{ workspace: HERE, task: "Sort the list by date" },
        ...{ title: "Sort the list by date", agents: [{ tool: "claude-code" }] },
      });
      assert.equal(
        await page.getByRole("status").filter({ hasText: "Work started" }).innerText(),
        "Work started. Its plan appears here when it arrives",
      );
      // The next one begins empty.
      await page.keyboard.press("Control+n");
      assert.equal(await field(page).inputValue(), "");
    }));

  for (const [language, theme, size] of [
    ["ko", "dark", { width: 1440, height: 900 }],
    ["en", "light", { width: 1440, height: 900 }],
    ["ko", "light", { width: 424, height: 800 }],
  ])
    test(`its window can be read over the timeline: ${language}, ${theme}, ${size.width} wide`, () =>
      open({ language, theme, size }, async (view, page) => {
        await page.keyboard.press("Control+n");
        await page.getByRole("dialog").waitFor();
        await settled(view);
        assert.deepEqual(await measure(page, { within: "[role=dialog]" }), []);
        assert.deepEqual(await measureControls(page, { within: "[role=dialog]" }), []);
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        assert.deepEqual(await view.calls("coderun.start"), []);
      }));

  test("is not offered while the host is away", () =>
    open({ scene: "pro-offline" }, async (_view, page) => {
      await menu(page);
      for (const name of [/^New task/, /^Open a folder/])
        assert.ok(await page.getByRole("menuitem", { name }).isDisabled());
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+n");
      assert.equal(await dialog(page).count(), 0);
    }));
});

describe("another folder", { concurrency: 3 }, () => {
  const NOTES = "w-notes-api";
  const ask = async (view, page) => {
    await page.keyboard.press("Control+o");
    await page.waitForFunction(() =>
      window.harness.log.some((one) => one.kind === "act" && one.action.do === "folder"),
    );
    assert.equal((await view.acts("folder")).length, 1);
  };

  test("is on screen when it was chosen", () =>
    open({ answers: { folder: done(NOTES) } }, async (view, page) => {
      assert.equal(await shown(page), HERE);
      await ask(view, page);
      for (const end = Date.now() + 3_000; (await shown(page)) !== NOTES;)
        assert.ok(Date.now() < end, "the project did not change");
    }));

  test("changes nothing when none was chosen, and is asked for once at a time", () =>
    open({ answers: { folder: { never: true } } }, async (view, page) => {
      await ask(view, page);
      await page.keyboard.press("Control+o");
      assert.equal((await view.acts("folder")).length, 1);
      assert.equal(await shown(page), HERE);
    }));
});

// The screens before a call have their tests in tests/ui/before/.
test("in a window without a project both begin, and each asks for the folder", async () => {
  for (const keys of ["Control+o", "Control+n"]) {
    const view = await harness.open({
      address: "pro:first",
      settings: { screens: NEW },
      language: "en",
      change: (sample) => void (sample.state.requests = []),
    });
    await view.page.locator(".tl-before").waitFor();
    await view.page.keyboard.press(keys);
    await view.page.waitForFunction(() =>
      window.harness.log.some((one) => one.kind === "act" && one.action.do === "folder"),
    );
    // None was chosen, so nothing began.
    assert.equal((await view.acts("folder")).length, 1);
    assert.equal(await view.page.getByRole("dialog").count(), 0);
    assert.deepEqual(view.problems, []);
    await view.close();
  }
});

test("the canvas of Lite offers both, as the timeline does", async () => {
  const view = await harness.open({ scene: "lite-now", language: "en" });
  await view.page.locator(".cv-end").waitFor();
  await menu(view.page);
  for (const name of [/^New task/, /^Open a folder/])
    assert.ok(await view.page.getByRole("menuitem", { name }).isEnabled());
  await view.page.keyboard.press("Escape");
  await view.page.keyboard.press("Control+n");
  await dialog(view.page).waitFor();
  assert.deepEqual(view.problems, []);
  await view.close();
});
