// What changed after an earlier time (docs/desktop.md section 12.9).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { at } from "../drafts.ts";
import { openHarness } from "../harness.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const withTime = async (minute, options, run) => {
  const view = await harness.open({ address: "pro:rewind", ...options });
  try {
    await view.pro("showAt", at(minute));
    await view.page.getByRole("heading", { name: /^Changed after/ }).waitFor();
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const list = (page) => page.getByRole("listbox", { name: "Files changed since then" });
/** Time, who, file, lines. */
const rowsOf = (page) =>
  list(page)
    .getByRole("option")
    .evaluateAll((rows) =>
      rows.map((row) => [
        row.querySelector("time").textContent,
        [...row.querySelectorAll(".ui-mark")].map((mark) => mark.ariaLabel).join(" "),
        row.querySelector("code").textContent,
        row.querySelector(".ui-counts")?.textContent ?? "",
      ]),
    );

describe("changed after an earlier time", { concurrency: 4 }, () => {
  test("each file once, with its last change, who made it and all its lines since then", () =>
    withTime(850, {}, async (_, page) => {
      await list(page).getByText("−5").waitFor();
      assert.deepEqual(await rowsOf(page), [
        ["14:22", "Codex", "store.mjs", "+9 −3"],
        ["14:24", "Claude Code", "budget.mjs", "+14"],
        ["14:27", "Claude Code", "add.mjs", "+5 −1"],
        ["14:30", "Cursor", "README.md", "−5"],
        ["14:32", "Claude Code", "package.json", "+1"],
        ["14:32", "Claude Code", "package-lock.json", ""],
        // Made in a copy before, in the project since its result was applied.
        ["14:33", "Codex", "csv.mjs", "+2 −1"],
        ["14:33", "Codex", "dates.mjs", "+4"],
        ["14:33", "Codex", "csv.test.mjs", "+4"],
      ]);
      await page.getByText("Changed after 14:10").waitFor();
    }));

  test("the numbers are asked for from the first change on, by the one question for changes", () =>
    withTime(866, {}, async (view, page) => {
      await list(page).getByText("+5 −1").waitFor();
      const asked = (await view.calls("app.changes")).filter(({ until }) => until === undefined);
      assert.ok(asked.some(({ since }) => since > at(866)));
    }));

  test("a click selects the file, and so do the arrows with Enter", () =>
    withTime(850, {}, async (_, page) => {
      await list(page).getByText("add.mjs").click();
      assert.equal(await list(page).getByRole("option", { selected: true }).count(), 1);
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      const selected = await list(page).getByRole("option", { selected: true }).textContent();
      assert.match(selected, /budget\.mjs/);
    }));

  test("`Play from here` runs, and the list gets shorter; `Back to now` ends it", () =>
    withTime(850, {}, async (view, page) => {
      // The bar of the timeline has the same button.
      const play = page.locator(".pro-panel-side").getByRole("button", { name: "Play from here" });
      await play.click();
      const pause = page.locator(".pro-panel-side").getByRole("button", { name: "Pause" });
      await pause.waitFor();
      await pause.click();
      await play.waitFor();
      await view.pro("showAt", at(870));
      await list(page).getByText("budget.mjs").waitFor({ state: "detached" });
      assert.equal((await rowsOf(page)).length, 5);
      await page.getByRole("button", { name: "Back to now" }).click();
      await page.getByRole("heading", { name: /^Changed after/ }).waitFor({ state: "detached" });
      await page.getByRole("tab", { name: "Properties" }).waitFor();
    }));

  test("nothing changed since, and a host that does not say the numbers", async () => {
    await withTime(899, {}, async (_, page) => {
      await page.getByText("No file changed after this.").waitFor();
    });
    const no = { "app.changes": { error: { kind: "state", message: "No." } } };
    await withTime(850, { answers: no }, async (_, page) => {
      await list(page).waitFor();
      const rows = await rowsOf(page);
      assert.equal(rows.length, 9);
      assert.ok(rows.every(([, , , lines]) => lines === ""));
    });
  });
});
