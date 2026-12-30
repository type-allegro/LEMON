// The check command of the folder of a paired computer in the general settings (docs/inside.md section
// 9.3, docs/canvas-timeline.md section 15.4): below that of the project here, and saved by its own host.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { REFUSED } from "../git/states.ts";
import { refusing, SLIM } from "../git/places.ts";
import { openHarness } from "../harness.ts";
import { openChecksWith, settled } from "./places.ts";
import {
  answerThere,
  askedOf,
  AWAY,
  comesBack,
  folder,
  goesAway,
  having,
  LONG,
  NAS,
  THERE,
} from "./there.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const part = (page) => page.getByRole("region", { name: "Check command" });
const field = (page, project) =>
  part(page).getByRole("textbox", { name: `Check command of ${project}`, exact: true });
const at = (one, checks = { set: "make check", found: null }, more = []) =>
  having(one, {}, { projects: [folder(THERE, { checks }), ...more] });
const SAVED = { result: { set: "npm run check", found: null } };
const inSettings = async (mode, there, options, run) => {
  const view = await openChecksWith(harness, mode, there, options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const namesOf = (page) =>
  part(page)
    .getByRole("textbox")
    .evaluateAll((all) => all.map((one) => one.ariaLabel));

for (const mode of ["lite", "pro"])
  describe(`the check command of a folder there, ${mode}`, { concurrency: 3 }, () => {
    test("stands below that of the project here, with its computer", () =>
      inSettings(
        mode,
        [at(NAS), at(LONG, undefined, [folder("p-else", { repo: "a".repeat(40) })])],
        {},
        async (_view, page) => {
          assert.deepEqual(await namesOf(page), [
            "Check command of expense-cli",
            "Check command of expense-cli on nas",
            `Check command of expense-cli on ${LONG.name}`,
            "Check command of bench",
          ]);
          assert.equal(await field(page, "expense-cli on nas").inputValue(), "make check");
          assert.equal(await field(page, "expense-cli").inputValue(), "");
          assert.deepEqual(await part(page).locator(".where").allInnerTexts(), ["nas", LONG.name]);
        },
      ));

    test("is saved by the host there, and the one here stays", () =>
      inSettings(mode, [at(NAS)], {}, async (view, page) => {
        await answerThere(view, NAS, { "app.checks": SAVED });
        await field(page, "expense-cli on nas").fill("npm run check");
        await page.keyboard.press("Enter");
        await part(page).getByText("Saved").waitFor();
        assert.deepEqual(await askedOf(view, "app.checks"), [
          { to: NAS.ref, params: { project: THERE, command: "npm run check" } },
        ]);
        assert.equal(await field(page, "expense-cli on nas").inputValue(), "npm run check");
        assert.equal(await field(page, "expense-cli").inputValue(), "");
      }));

    test("a refusal stands below its field", () =>
      inSettings(mode, [at(NAS)], {}, async (view, page) => {
        await answerThere(view, NAS, { "app.checks": refusing(REFUSED.command) });
        await field(page, "expense-cli on nas").fill("npm run lint; npm test");
        await page.keyboard.press("Tab");
        const row = part(page).getByRole("group", { name: "expense-cli on nas" });
        await row.getByRole("alert").waitFor();
        assert.equal(await part(page).getByRole("alert").count(), 1);
        assert.equal(await field(page, "expense-cli on nas").getAttribute("aria-invalid"), "true");
      }));

    test("stands still while the computer is away, and keeps what was typed", () =>
      inSettings(mode, [at(NAS)], {}, async (view, page) => {
        const there = field(page, "expense-cli on nas");
        await there.fill("npm run check");
        await goesAway(view, NAS);
        await part(page).getByText(AWAY.en(NAS)).waitFor();
        assert.ok(await there.isDisabled());
        assert.equal(await there.inputValue(), "npm run check");
        assert.ok(await field(page, "expense-cli").isEnabled());
        await settled(view);
        assert.deepEqual(await askedOf(view, "app.checks"), []);
        await comesBack(view, NAS);
        await answerThere(view, NAS, { "app.checks": SAVED });
        await there.press("Enter");
        await part(page).getByText("Saved").waitFor();
        assert.equal((await askedOf(view, "app.checks")).length, 1);
      }));

    test("nothing goes over the edge of the narrowest window with a long name", () =>
      inSettings(mode, [at(LONG)], { size: SLIM }, async (view, page) => {
        await goesAway(view, LONG);
        const over = await part(page).evaluate((box) => {
          const { right } = box.getBoundingClientRect();
          return [...box.querySelectorAll(".git *")]
            .filter((one) => !one.closest(".where-name") && !one.closest("[data-tip-cut]"))
            .filter((one) => one.getBoundingClientRect().right > right + 1)
            .map((one) => one.className);
        });
        assert.deepEqual(over, []);
      }));
  });
