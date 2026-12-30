// The setting `Look for a newer version` (docs/desktop.md section 14.12). The bridge of the tests
// answers: nothing here asks the network.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { NEWER, onUpdate, openSettings, SETTINGS } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens the page, runs the test, and expects no error and no request to the outside. */
const atGeneral = async (options, run) => {
  const view = await harness.open({ address: "lite:ask", ...SETTINGS, ...options });
  try {
    await openSettings(view, "general");
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const NAME = /^(Look for a newer version|새 버전 확인)$/;
const row = (page) =>
  page.locator(".setting").filter({ has: page.getByRole("switch", { name: NAME }) });
const quiet = (page) => row(page).getByRole("status");
const says = (page, text) => quiet(page).filter({ hasText: text }).waitFor();
const turn = (page) => row(page).getByRole("switch");
const look = (page) => row(page).getByRole("button", { name: /^(Look now|지금 확인)$/ });
const changes = async (view) => (await view.acts("settings")).map(({ change }) => change);
const looks = async (view) =>
  (await view.acts("update")).filter(({ what }) => what === "look").length;

describe("the setting of a newer version", { concurrency: 4 }, () => {
  test("off, the line says that LEMON does not look, and on it says what is known", () =>
    atGeneral({}, async (view, page) => {
      await says(page, /^LEMON 0\.1\.0\. No newer version is known\.$/);
      assert.equal(await turn(page).isChecked(), true);
      await turn(page).click();
      await says(page, /^LEMON 0\.1\.0\. It does not look by itself\.$/);
      assert.equal(await turn(page).isChecked(), false);
      await turn(page).press("Space");
      await says(page, "No newer version is known.");
      assert.deepEqual(await changes(view), [{ updates: false }, { updates: true }]);
      assert.equal(await looks(view), 0, "the switch alone asks for nothing");
    }));

  test("`Look now` says when it found none", () =>
    atGeneral({}, async (view, page) => {
      await onUpdate(view, "look", { update: { state: "none" } });
      await look(page).click();
      await says(page, /^LEMON 0\.1\.0\. No newer version found at \d\d:\d\d\.$/);
      assert.equal(await looks(view), 1);
    }));

  test("`Look now` says which one it found, also when LEMON does not look by itself", () =>
    atGeneral({ settings: { updates: false } }, async (view, page) => {
      await says(page, "It does not look by itself.");
      await onUpdate(view, "look", { update: NEWER.found });
      await look(page).press("Enter");
      await says(page, /^LEMON 0\.1\.0\. Version 0\.2\.0 is here\.$/);
      assert.equal(await turn(page).isChecked(), false);
      assert.deepEqual(await changes(view), []);
    }));

  test("while it looks it says so, and a second press asks for nothing", () =>
    atGeneral({}, async (view, page) => {
      await onUpdate(view, "look", { never: true });
      await look(page).click();
      await says(page, "Looking…");
      await look(page).click({ force: true });
      assert.equal(await looks(view), 1);
    }));

  test("a refusal stands below, and the line is as before", () =>
    atGeneral({}, async (view, page) => {
      await onUpdate(view, "look", { error: { message: "LEMON is closing." } });
      await look(page).click();
      await page.getByRole("alert").filter({ hasText: "LEMON is closing." }).waitFor();
      await says(page, "No newer version is known.");
    }));

  test("what comes meanwhile is told, and nobody looks while one is installed", () =>
    atGeneral({}, async (view, page) => {
      await view.send({ type: "update", update: NEWER.getting });
      await says(page, "Version 0.2.0 is being installed.");
      assert.equal(await look(page).isDisabled(), true);
      await view.send({ type: "update", update: NEWER.failed });
      await says(page, "Version 0.2.0 was not installed.");
      assert.equal(await look(page).isDisabled(), false);
    }));

  test("Korean says the same", () =>
    atGeneral({ language: "ko" }, async (view, page) => {
      await says(page, /^LEMON 0\.1\.0\. 확인된 새 버전이 없습니다\.$/);
      await onUpdate(view, "look", { update: { state: "none" } });
      await look(page).click();
      await says(page, /\d\d:\d\d에 찾은 새 버전이 없습니다\.$/);
      await view.send({ type: "update", update: NEWER.found });
      await says(page, /0\.2\.0 버전이 나왔습니다\.$/);
      await turn(page).click();
      await says(page, /자동으로 확인하지 않습니다\.$/);
    }));

  for (const width of [1440, 480])
    test(`${width}: it can be read and reached, whatever is known`, async () => {
      for (const [language, theme] of [
        ["en", "dark"],
        ["ko", "light"],
      ])
        await atGeneral({ size: { width, height: 700 }, language, theme }, async (view, page) => {
          await turn(page).scrollIntoViewIfNeeded();
          // The rest of the page is measured in settings.test.mjs.
          const within = ".setting:has([role=switch])";
          for (const update of [{ state: "none" }, NEWER.found, NEWER.getting, NEWER.failed]) {
            await view.send({ type: "update", update });
            await page.waitForTimeout(50);
            const about = `${update.state} ${language}`;
            assert.deepEqual(await measure(page, { within, quiet: ":disabled" }), [], about);
            assert.deepEqual(await measureControls(page, { within }), [], about);
          }
        });
    });
});
