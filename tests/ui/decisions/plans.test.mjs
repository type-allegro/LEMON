// The plans that were replaced or finished (docs/desktop.md section 12.9): the row in the menu of the
// project and the window it opens.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { withOlder, withTasks } from "./states.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const withMenu = async (options, run) => {
  const view = await harness.open({ address: "pro:pmenu", ...options });
  const { page } = view;
  const open = async () => {
    await page.getByRole("button", { name: /expense-cli/ }).click();
    await page.getByRole("menu").waitFor();
    return page.getByRole("menuitem", { name: "Earlier plans…" });
  };
  try {
    await run(open, page, view);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const asked = (page) =>
  page.waitForFunction(() => window.harness.log.some(({ method }) => method === "plan.list"));

describe("earlier plans", { concurrency: 4 }, () => {
  test("without one the menu has no such row", () =>
    withMenu({}, async (open, page) => {
      await asked(page);
      assert.equal(await (await open()).count(), 0);
    }));

  test("Lite has no such row", () =>
    withMenu({ address: "lite:ask", change: withOlder }, async (open) => {
      assert.equal(await (await open()).count(), 0);
    }));

  test("the row opens them, the newest first, with percentage, state and day", () =>
    withMenu({ change: withOlder }, async (open, page) => {
      await asked(page);
      await (await open()).click();
      const dialog = page.getByRole("dialog", { name: "Earlier plans" });
      const rows = dialog.getByRole("list", { name: "Earlier plans" }).getByRole("button");
      assert.deepEqual(await rows.allTextContents(), [
        "First version100%, Finished, 21 Dec",
        "Read bank exports by month and shop64%, Replaced, 5 Dec",
      ]);
      await dialog.getByRole("heading", { name: "First version" }).waitFor();

      // From the keyboard to the other one, with its reasons and a step that was taken out.
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      const page2 = dialog.getByRole("region", { name: "Read bank exports by month and shop" });
      await page2.getByText("The bank writes amounts with a comma.").waitFor();
      await page2.getByText("Nobody reads the old file any more.").waitFor();
      assert.equal(await page2.getByText("dropped", { exact: true }).count(), 1);
      // It can be read and nothing else.
      assert.equal(await page2.locator("button, input, textarea, a").count(), 0);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    }));

  test("a step in progress says what the percentage counts, and a plan without steps no 0%", () =>
    withMenu({ change: withTasks }, async (open, page) => {
      await asked(page);
      await (await open()).click();
      const dialog = page.getByRole("dialog", { name: "Earlier plans" });
      const rows = dialog.getByRole("list", { name: "Earlier plans" }).getByRole("button");
      assert.equal((await rows.allTextContents())[2], "Read every bankNo steps left, 4 Dec");
      await rows.nth(1).click();
      const shown = dialog.getByRole("region", { name: "Read bank exports by month and shop" });
      // One of its four tasks is finished; its agent had said 90%.
      await shown.getByText("in progress, 25%", { exact: true }).waitFor();
      assert.equal(await shown.getByText("90%").count(), 0);
    }));
});
