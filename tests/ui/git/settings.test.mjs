// The check command of each project in the general settings (docs/inside.md section 7).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { SELECT_ALL } from "../keys.ts";
import { HERE, openChecks, refusing, settled, tabTo } from "./places.ts";
import { REFUSED } from "./states.ts";
import { sent } from "./window.mjs";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const FIVE = [
  { name: "expense-cli", checks: { set: null, found: "npm test" } },
  { name: "shop-web", above: "work", checks: { set: "npm run lint && npm test", found: null } },
  { name: "shop-web", above: "old" },
  { name: "notes-api" },
  { name: "bench" },
];
const part = (page) => page.getByRole("region", { name: "Check command" });
const field = (page, project) =>
  part(page).getByRole("textbox", { name: `Check command of ${project}`, exact: true });
const inSettings = async (mode, projects, options, run) => {
  const view = await openChecks(harness, mode, projects, options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};

for (const mode of ["lite", "pro"])
  describe(`the check commands, ${mode}`, { concurrency: 3 }, () => {
    test("are not there without a project", () =>
      inSettings(mode, [], {}, async (_view, page) => {
        await page.getByRole("dialog").getByText("Open files in").waitFor();
        assert.equal(await part(page).count(), 0);
      }));

    test("have a row for one project, with the command LEMON finds as a hint", () =>
      inSettings(mode, FIVE.slice(0, 1), {}, async (_view, page) => {
        assert.equal(await part(page).getByRole("textbox").count(), 1);
        assert.equal(await field(page, "expense-cli").inputValue(), "");
        assert.equal(await field(page, "expense-cli").getAttribute("placeholder"), "npm test");
      }));

    test("have a row for each of five, and two of one name say the folder above", () =>
      inSettings(mode, FIVE, {}, async (_view, page) => {
        const names = await part(page)
          .getByRole("textbox")
          .evaluateAll((all) => all.map((one) => one.ariaLabel));
        assert.deepEqual(names, [
          "Check command of expense-cli",
          "Check command of shop-web (work)",
          "Check command of shop-web (old)",
          "Check command of notes-api",
          "Check command of bench",
        ]);
        assert.equal(await field(page, "shop-web (work)").inputValue(), "npm run lint && npm test");
        assert.equal(await field(page, "bench").getAttribute("placeholder"), "LEMON found none");
      }));

    test("are set and emptied by keys alone, each for its own project", () =>
      inSettings(mode, FIVE, {}, async (view, page) => {
        await view.answer("app.checks", { result: { set: "npm run check", found: "npm test" } });
        await tabTo(page, 'input[aria-label="Check command of expense-cli"]');
        await page.keyboard.type("npm run check");
        await page.keyboard.press("Enter");
        const row = part(page).locator(".setting", { hasText: "expense-cli" });
        await row.getByText("Saved").waitFor();
        await view.answer("app.checks", { result: { set: null, found: "npm test" } });
        await page.keyboard.press(SELECT_ALL);
        await page.keyboard.press("Delete");
        await page.keyboard.press("Tab");
        await settled(view);
        assert.equal(await field(page, "expense-cli").inputValue(), "");
        assert.deepEqual(await sent(view, "app.checks"), [
          { project: HERE, command: "npm run check" },
          { project: HERE, command: "" },
        ]);
      }));

    test("say what the host refused below their field, and keep the words", () =>
      inSettings(
        mode,
        FIVE.slice(0, 2),
        { answers: { "app.checks": refusing(REFUSED.command) } },
        async (_view, page) => {
          await field(page, "expense-cli").fill("npm test");
          await page.keyboard.press("Enter");
          await part(page).getByRole("alert").waitFor();
          assert.equal(await field(page, "expense-cli").inputValue(), "npm test");
        },
      ));

    test("Escape leaves the field, and the next one closes the settings", () =>
      inSettings(mode, FIVE, {}, async (_view, page) => {
        await field(page, "notes-api").focus();
        await page.keyboard.press("Escape");
        await page.waitForTimeout(100);
        assert.equal(await page.getByRole("dialog").count(), 1);
        assert.notEqual(await page.evaluate(() => document.activeElement?.nodeName), "INPUT");
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
      }));
  });
