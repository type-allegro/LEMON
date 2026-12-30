// `Remove LEMON…` in the settings (docs/desktop.md section 14.12). The bridge of the tests answers:
// nothing here removes anything.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { NOT_REMOVED, openSettings, REMOVAL, SETTINGS } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens the page, runs the test, and expects no error and no request to the outside. */
const atAbout = async ({ answers, ...options }, run) => {
  const view = await harness.open({
    ...{ address: "lite:ask", ...SETTINGS, ...options },
    answers: { ...SETTINGS.answers, removal: { result: REMOVAL }, ...answers },
  });
  try {
    await openSettings(view, "about");
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const show = (page) => page.getByRole("button", { name: /^(Remove LEMON…|LEMON 제거…)$/ });
const question = (page) =>
  page.getByRole("group", {
    name: /^(Remove LEMON from this computer\?|이 컴퓨터에서 LEMON을 제거할까요\?)$/,
  });
const inside = (page, name) => question(page).getByRole("button", { name, exact: true });
const box = (page) => question(page).getByRole("checkbox");
const ask = async (page) => {
  await show(page).click();
  await question(page).waitFor();
};
const removed = (view) => view.acts("remove");
const REFUSED = { error: { message: "The uninstaller could not be started." } };

describe("removing LEMON", { concurrency: 4 }, () => {
  test("it is the last thing of the page and not red, and a press reads what would go", () =>
    atAbout({}, async (view, page) => {
      const region = page.getByRole("dialog").getByRole("region", { name: "About" });
      const names = await region
        .getByRole("button")
        .evaluateAll((all) => all.map((one) => one.innerText));
      assert.deepEqual(names, ["Show", "Remove LEMON…"]);
      const colour = (one) => one.evaluate((all) => getComputedStyle(all).color);
      const quiet = await colour(show(page));
      assert.deepEqual(await view.acts("removal"), [], "nothing is read before the press");
      await ask(page);
      assert.deepEqual(await view.acts("removal"), [{ do: "removal" }]);
      assert.equal(await page.getByRole("dialog").count(), 1, "no dialog opens for it");
      assert.notEqual(await colour(inside(page, "Remove LEMON")), quiet);
      const text = await question(page).innerText();
      for (const part of [
        ...REMOVAL.program,
        "LEMON’s entries are taken out of the settings of Claude Code and Codex.",
        "Delete the records too",
        REMOVAL.records.path,
        "269 MB",
      ])
        assert.ok(text.includes(part), part);
      assert.equal(await box(page).isChecked(), false);
      assert.deepEqual(await removed(view), []);
    }));

  test("the records stay unless the box is ticked", async () => {
    for (const records of [false, true])
      await atAbout({ answers: { remove: { never: true } } }, async (view, page) => {
        await ask(page);
        if (records) await box(page).click();
        await inside(page, "Remove LEMON").click();
        await inside(page, "Removing…").waitFor();
        assert.deepEqual(await removed(view), [{ do: "remove", records }]);
      });
  });

  test("once it goes, nothing else can be pressed, also after another page was open", () =>
    atAbout({ answers: { remove: { never: true } } }, async (view, page) => {
      await ask(page);
      await inside(page, "Remove LEMON").click();
      const isOff = async () => {
        await inside(page, "Removing…").waitFor();
        assert.equal(await inside(page, "Cancel").isDisabled(), true);
        assert.equal(await box(page).isDisabled(), true);
        assert.equal(await page.getByRole("button", { name: "Show" }).isDisabled(), true);
        await inside(page, "Removing…").click({ force: true });
      };
      await isOff();
      await page.getByRole("dialog").getByRole("button", { name: "General" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "About" }).click();
      await isOff();
      assert.equal((await removed(view)).length, 1);
    }));

  test("`Cancel` closes the question, and the next one begins again", () =>
    atAbout({}, async (view, page) => {
      await ask(page);
      await box(page).click();
      await inside(page, "Cancel").click();
      await question(page).waitFor({ state: "detached" });
      await ask(page);
      assert.equal(await box(page).isChecked(), false);
      assert.equal((await view.acts("removal")).length, 2, "it is read again");
      assert.deepEqual(await removed(view), []);
    }));

  test("a refusal stands in the question, which stays open as it was", () =>
    atAbout({ answers: { remove: REFUSED } }, async (view, page) => {
      await ask(page);
      await box(page).click();
      await inside(page, "Remove LEMON").click();
      const alert = question(page).getByRole("alert");
      await alert.filter({ hasText: REFUSED.error.message }).waitFor();
      assert.equal(await box(page).isChecked(), true);
      await view.answer("remove", { never: true });
      await inside(page, "Remove LEMON").click();
      await inside(page, "Removing…").waitFor();
      assert.equal(await alert.innerText(), "");
      assert.equal((await removed(view)).length, 2);
    }));

  test("a LEMON that cannot be removed says why, and asks nothing", async () => {
    for (const [language, why] of [
      ["en", "This copy of LEMON is not installed, so there is nothing to remove."],
      ["ko", "설치하지 않고 실행한 LEMON이라 제거할 것이 없습니다."],
    ])
      await atAbout(
        { language, answers: { removal: { result: NOT_REMOVED } } },
        async (view, page) => {
          await show(page).click();
          await page.getByRole("status").filter({ hasText: why }).waitFor();
          assert.equal(await question(page).count(), 0);
          assert.equal(await page.getByRole("checkbox").count(), 0);
          await show(page).click();
          await page.getByText(why).waitFor({ state: "detached" });
          assert.deepEqual(await removed(view), []);
        },
      );
  });

  test("while work runs the question says how much, and it can be removed after it", () =>
    atAbout({}, async (view, page) => {
      await view.put({ running: 2 });
      await ask(page);
      const said = question(page).getByRole("status");
      await said.filter({ hasText: "2 tasks you started here are still running." }).waitFor();
      assert.equal(await inside(page, "Remove LEMON").isDisabled(), true);
      await view.put({ running: 1 });
      await said.filter({ hasText: "One task you started here is still running." }).waitFor();
      await view.put({ running: 0 });
      await page.waitForFunction(
        () => ![...document.querySelectorAll(".settings-removal button")].some((b) => b.disabled),
      );
      assert.equal(await said.innerText(), "");
    }));

  test("the keyboard alone asks, ticks, cancels and removes", () =>
    atAbout({ answers: { remove: { never: true } } }, async (view, page) => {
      const isAt = (one) => one.evaluate((element) => element === document.activeElement);
      await show(page).press("Enter");
      await question(page).waitFor();
      await page.waitForTimeout(50);
      assert.ok(await isAt(question(page)), "a screen reader reads the question");
      // The first path is short, so the box is the first thing that can be used.
      await page.keyboard.press("Tab");
      assert.ok(await isAt(box(page)));
      await page.keyboard.press("Space");
      assert.equal(await box(page).isChecked(), true);
      await page.keyboard.press("Tab");
      assert.ok(await isAt(inside(page, "Cancel")), "the harmless one comes first");
      await page.keyboard.press("Enter");
      await question(page).waitFor({ state: "detached" });
      await page.waitForTimeout(50);
      assert.ok(await isAt(show(page)));
      await page.keyboard.press("Enter");
      await question(page).waitFor();
      await page.waitForTimeout(50);
      for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await inside(page, "Removing…").waitFor();
      assert.deepEqual(await removed(view), [{ do: "remove", records: false }]);
    }));

  for (const width of [1440, 480])
    test(`${width}: the question can be read and reached, and a long path has its whole text`, async () => {
      const long = `~\\AppData\\Local\\${"a-long-name\\".repeat(12)}lemonade`;
      const removal = {
        ...REMOVAL,
        program: [...REMOVAL.program, long],
        records: { ...REMOVAL.records, path: long },
      };
      for (const [language, theme] of [
        ["en", "light"],
        ["ko", "dark"],
      ])
        await atAbout(
          {
            ...{ size: { width, height: 700 }, language, theme },
            answers: { removal: { result: removal }, remove: REFUSED },
          },
          async (view, page) => {
            const within = "[role=dialog]";
            const check = async (about) => {
              assert.deepEqual(
                await measure(page, { within, quiet: ":disabled" }),
                [],
                `${about} ${language}`,
              );
              assert.deepEqual(await measureControls(page, { within }), [], `${about} ${language}`);
            };
            await check("closed");
            await ask(page);
            await check("asked");
            for (const path of await question(page)
              .locator(".ui-cut")
              .filter({ hasText: long })
              .all()) {
              const { height } = await path.boundingBox();
              assert.ok(height < 24, `one row, ${height}`);
              await path.hover();
              await page.locator(".ui-tooltip", { hasText: long }).waitFor();
              await page.mouse.move(0, 0);
            }
            await question(page).getByRole("button").last().click();
            await question(page).getByRole("alert").filter({ hasText: /./ }).waitFor();
            await page.mouse.move(0, 0);
            await page.waitForTimeout(50);
            await check("refused");
            await view.put({ running: 1 });
            await question(page).getByRole("status").filter({ hasText: /./ }).waitFor();
            await check("works");
          },
        );
    });
});
