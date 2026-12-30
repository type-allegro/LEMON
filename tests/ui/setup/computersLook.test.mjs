// Every state of the page `Computers` (docs/desktop.md section 14.13), measured as the other screens
// are: contrast, small letters, text that is cut, covered or off the screen, and a name and a visible
// focus for every control, in a wide window and in the narrowest one.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import {
  COMPUTER_STATES,
  LONG_COMPUTER,
  openComputers,
  openProjects,
  PROJECT_STATES,
  SETTINGS,
  WITH_REPOSITORIES,
} from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Opens a state, and expects no error and no request to the outside. */
const inState = async (state, options, run) => {
  const hasProjects = PROJECT_STATES.includes(state);
  const start = hasProjects ? WITH_REPOSITORIES : SETTINGS;
  const view = await harness.open({ address: "lite:ask", ...start, ...options });
  try {
    await (hasProjects ? openProjects : openComputers)(view, state);
    await view.page.mouse.move(0, 0);
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const within = "[role=dialog]";

// Letters are cut by a language, contrast is lost by a theme.
for (const width of [1440, 480])
  describe(`${width}`, { concurrency: 4 }, () => {
    for (const state of [...COMPUTER_STATES, ...PROJECT_STATES])
      for (const [language, theme] of [
        ["en", "light"],
        ["ko", "dark"],
      ])
        test(`${state.name}, ${language}, ${theme}`, () =>
          inState(state, { size: { width, height: 700 }, language, theme }, async (_view, page) => {
            assert.deepEqual(await measure(page, { within, quiet: ":disabled" }), []);
            assert.deepEqual(await measureControls(page, { within }), []);
            // Everything below the edge of the page is reached by scrolling down, not aside.
            const aside = await page
              .locator(".settings-page")
              .evaluate((one) => one.scrollWidth - one.clientWidth);
            assert.ok(aside <= 0, `${aside} px to the side`);
          }));
  });

test("a long name is one line with dots, and the pointer shows the whole of it", async () => {
  const list = COMPUTER_STATES.find(({ name }) => name === "list");
  for (const width of [1440, 480])
    await inState(list, { size: { width, height: 700 } }, async (_view, page) => {
      const name = page.locator(".settings-computers .ui-cut", { hasText: LONG_COMPUTER });
      await name.scrollIntoViewIfNeeded();
      const { height } = await name.boundingBox();
      assert.ok(height < 24, `one row, ${height}`);
      await name.hover();
      await page.locator(".ui-tooltip", { hasText: LONG_COMPUTER }).waitFor();
    });
});

test("a long name in a line ends with dots, and what is said of it stands whole beside it", async () => {
  for (const width of [1440, 480])
    await inState(
      PROJECT_STATES.find(({ name }) => name === "projects"),
      { size: { width, height: 700 } },
      async (_view, page) => {
        const line = page.locator(".settings-projects li li", { hasText: LONG_COMPUTER }).first();
        const buttons = await line.getByRole("button").all();
        assert.equal(buttons.length, 2);
        for (const name of await line.locator(".ui-cut").all()) {
          const { height } = await name.boundingBox();
          assert.ok(height < 24, `one row, ${height}`);
        }
        const name = line.locator(".ui-cut").first();
        await name.scrollIntoViewIfNeeded();
        await name.hover();
        await page.locator(".ui-tooltip", { hasText: LONG_COMPUTER }).waitFor();
      },
    );
});
