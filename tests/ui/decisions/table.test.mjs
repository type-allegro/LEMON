// The table of decisions and the permissions (docs/desktop.md section 12.9), as they are seen, clicked
// and used from the keyboard.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { at } from "../drafts.ts";
import { openHarness } from "../harness.ts";
import { decision, LONG, MANY, told } from "./states.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const withTable = async (options, run) => {
  const view = await harness.open({ address: "pro:ask", ...options });
  try {
    await view.pro("openDecisions");
    await view.page.locator(".decisions").waitFor();
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
/** The words of each row, cell by cell. */
const rowsOf = (page, name) =>
  page
    .getByRole("table", { name, exact: true })
    .locator("tbody tr")
    .evaluateAll((rows) =>
      rows.map((row) => [...row.children].map((cell) => cell.textContent.trim())),
    );
const chosen = (page) =>
  page.locator('.decisions tr[aria-current="true"]').evaluateAll((all) => all.length);
const focused = (page) => page.evaluate(() => document.activeElement.textContent.trim());
const properties = (page) => page.locator(".decisions-properties");
const allowed = (page) => rowsOf(page, "Permissions");

describe("the table of decisions", { concurrency: 4 }, () => {
  test("says what was assumed, decided and confirmed, the open ones first", () =>
    withTable({}, async (_, page) => {
      await page.getByRole("table", { name: "Decisions" }).waitFor();
      assert.deepEqual(await rowsOf(page, "Decisions"), [
        [
          "Open",
          "A budget month starts on the 1st, in local time",
          "Assumption",
          "budget.mjs",
          "14:21",
        ],
        ["Open", "Import skips rows without an amount", "Assumption", "csv.mjs", "14:11"],
        [
          "Settled",
          "Amounts are whole cents, never decimals",
          "You",
          "money.mjs store.mjs",
          "3 Dec",
        ],
        ["Settled", "expense list keeps its column order", "Confirmed", "table.mjs", "12 Dec"],
      ]);
      assert.equal(
        await page.locator(".decisions td code", { hasText: "expense list" }).count(),
        1,
      );
    }));

  test("a click anywhere on a row selects its decision, one on a file selects the file", () =>
    withTable({}, async (_, page) => {
      await page.locator(".decisions td", { hasText: "14:11" }).click();
      await properties(page)
        .getByRole("heading", { name: /Import skips rows/ })
        .waitFor();
      assert.equal(await chosen(page), 1);
      await page.getByRole("button", { name: "money.mjs" }).click();
      await properties(page).waitFor({ state: "detached" });
      assert.equal(await chosen(page), 0);
    }));

  test("one stop for Tab, the arrows go from row to row and across to the files", () =>
    withTable({ answers: told(MANY) }, async (_, page) => {
      await page.getByRole("button", { name: /The import takes/ }).focus();
      await page.keyboard.press("ArrowDown");
      assert.equal(await focused(page), "Days are read as year, month, day");
      await page.keyboard.press("Enter");
      await properties(page)
        .getByRole("heading", { name: /as year/ })
        .waitFor();
      await page.keyboard.press("ArrowRight");
      assert.equal(await focused(page), "csv.mjs");
      await page.keyboard.press("ArrowLeft");
      assert.equal(await focused(page), "Days are read as year, month, day");
      await page.keyboard.press("Tab");
      assert.match(await focused(page), /^Replaced and retired/);
    }));

  test("replaced and retired ones are behind a row that opens them", () =>
    withTable({ answers: told(MANY) }, async (_, page) => {
      await page.getByRole("table", { name: "Decisions" }).waitFor();
      assert.equal((await rowsOf(page, "Decisions")).length, 2);
      const fold = page.getByRole("button", { name: /^Replaced and retired/ });
      assert.equal(await fold.getAttribute("aria-expanded"), "false");
      await fold.click();
      assert.deepEqual(
        (await rowsOf(page, "Replaced and retired")).map(([state, text]) => [state, text]),
        [
          ["Retired", "Import writes a copy first"],
          ["Replaced", "Days are read as day, month, year"],
        ],
      );
    }));

  test("an earlier time has the table of then, and says nothing of permissions", () =>
    withTable({}, async (view, page) => {
      await page.getByRole("table", { name: "Permissions" }).waitFor();
      await view.pro("showAt", at(855));
      await page.getByRole("table", { name: "Permissions" }).waitFor({ state: "detached" });
      assert.deepEqual(
        (await rowsOf(page, "Decisions")).map(([state, , , file]) => [state, file]),
        [
          ["Open", "csv.mjs"],
          ["Settled", "money.mjs store.mjs"],
          ["Settled", "table.mjs"],
        ],
      );
    }));

  test("what an agent wrote is text, never markup", () =>
    withTable(
      { answers: told([decision(1, { value: "<b>x</b><img src=y>." })]) },
      async (_, page) => {
        await page.getByRole("button", { name: "<b>x</b><img src=y>" }).waitFor();
        assert.equal(await page.locator(".decisions :is(b, img)").count(), 0);
      },
    ));

  test("nothing decided yet, and a text of 400 letters", async () => {
    await withTable({ answers: told([]) }, (_, page) =>
      page.getByText("Nothing was decided or assumed yet.").waitFor(),
    );
    assert.equal(LONG.length, 400);
    await withTable({ answers: told(MANY) }, async (view, page) => {
      const row = page.getByRole("row", { name: /The import takes/ });
      assert.ok((await row.boundingBox()).height < 70);
      await view.pro("selectDecision", 1);
      await properties(page)
        .getByRole("heading", { name: /tells it$/ })
        .waitFor();
    });
  });

  test("a host that refuses is asked again by a button; what was there stays when it goes away", async () => {
    const no = { error: { kind: "state", message: "The journal is being read." } };
    await withTable({ answers: { "journal.decisions": no } }, async (view, page) => {
      const area = page.getByRole("region", { name: "Decisions", exact: true }).last();
      await area.getByText("The journal is being read.").waitFor();
      await view.answer("journal.decisions", told(MANY)["journal.decisions"]);
      await area.getByRole("button", { name: "Try again" }).click();
      await page.getByRole("table", { name: "Decisions" }).waitFor();
      await view.send({ type: "host", host: { state: "stopped", message: null } });
      assert.equal((await rowsOf(page, "Decisions")).length, 2);
    });
  });
});

describe("the permissions", { concurrency: 4 }, () => {
  const [YES, ASKS] = ["Allowed", "Asks"];

  test("each row says what the rules allow, everything else asks, Cursor has its own", () =>
    withTable({}, async (_, page) => {
      await page.getByRole("table", { name: "Permissions" }).waitFor();
      assert.deepEqual(await allowed(page), [
        ["Read files", YES, YES, "Set in Cursor"],
        ["Edit files", YES, YES],
        ["npm test", YES, YES],
        ["npm run bench", ASKS, YES],
        ["Any other command", ASKS, ASKS],
        ["Internet", ASKS, ASKS],
      ]);
    }));

  test("a rule goes at once and once, and the row with it", () =>
    withTable({ answers: { "approval.removeRule": { result: {} } } }, async (view, page) => {
      await page.getByRole("button", { name: "npm run bench" }).click();
      const { result } = await page.evaluate(() =>
        window.lemonade.call("approval.rules", { workspace: "w-expense-cli" }),
      );
      const rules = result.rules.filter(({ id }) => id !== "rule-4");
      await view.answer("approval.rules", { result: { rules } });
      await page.getByRole("menuitem", { name: /^Remove npm run bench/ }).click();
      await page.getByRole("button", { name: "npm run bench" }).waitFor({ state: "detached" });
      assert.deepEqual(
        (await view.calls("approval.removeRule")).map(({ rule }) => rule),
        ["rule-4"],
      );
      assert.equal((await allowed(page)).length, 5);
      // The focus is where the next Tab goes on from here, on no button that could be pressed.
      assert.equal(
        await page.evaluate(() => document.activeElement.getAttribute("aria-label")),
        "Permissions",
      );
    }));

  test("a refusal stands in the row, and the rule stays", () =>
    withTable(
      { answers: { "approval.removeRule": { error: { kind: "state", message: "Not now." } } } },
      async (_, page) => {
        await page.getByRole("button", { name: "npm test" }).click();
        await page.getByRole("menuitem", { name: /^Remove/ }).click();
        await page
          .locator(".decisions-may tr", { hasText: "npm test" })
          .getByText("Not now.")
          .waitFor();
      },
    ));

  test("from the keyboard; `Rules…` opens the page of the settings", () =>
    withTable({}, async (_, page) => {
      await page.getByRole("button", { name: "Read files" }).focus();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      assert.equal(await focused(page), "npm test");
      await page.keyboard.press("Enter");
      // The menu takes the focus a moment after it is drawn.
      await page.waitForFunction(() => document.activeElement.role === "menuitem");
      await page.keyboard.press("End");
      // The menu moves the focus a moment after the key: Enter before that chooses the first row.
      await page.waitForFunction(() => document.activeElement.textContent.trim() === "Rules…");
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").getByRole("region", { name: "Rules" }).waitFor();
    }));

  test("while the host is away no rule can be taken away", () =>
    withTable({}, async (view, page) => {
      await page.getByRole("button", { name: "npm test" }).waitFor();
      await view.send({ type: "host", host: { state: "stopped", message: null } });
      await page.getByRole("button", { name: "npm test" }).click();
      const remove = page.getByRole("menuitem", { name: /^Remove/ });
      assert.equal(await remove.getAttribute("aria-disabled"), "true");
    }));
});
