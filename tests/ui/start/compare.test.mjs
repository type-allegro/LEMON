// Two versions of a file beside each other (docs/desktop.md sections 7.14 and 12.10).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  answerOf,
  askedFor,
  button,
  checkedAgain,
  CSV,
  done,
  proOf,
  refused,
  windows,
} from "./window.mjs";

const inWindow = windows();
const TWO = "pro:two";
const SAMPLE = answerOf(TWO, "app.compare", CSV);
const OTHER = "src/io/dates.mjs";
const table = (page) => page.getByRole("table");
const row = (page, name) =>
  table(page)
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: new RegExp(`^${name}( ,|$)`) }) });
const cells = async (page, name) =>
  (await row(page, name).getByRole("cell").allInnerTexts()).map((text) => text.trim());

const compared = (answer, run) =>
  inWindow({ address: TWO, answers: { "app.compare": answer } }, async (view, page) => {
    await view.pro("openCompare", CSV);
    await run(view, page);
  });

describe("two versions", { concurrency: 4 }, () => {
  test("stand beside the project, yellow only where they differ", () =>
    compared(done(SAMPLE), async (view, page) => {
      await row(page, "Time").waitFor();
      const heads = await table(page).getByRole("columnheader").allInnerTexts();
      assert.equal(heads.length, 3);
      assert.equal(heads[0], "main now");
      assert.match(heads[1], /^Codex/);
      assert.deepEqual(await cells(page, "03/04/2026"), ["2026-03-03", "2026-04-03", "2026-03-04"]);
      assert.deepEqual(await cells(page, "25/12/2025"), ["fails", "2025-12-25", "2025-12-25"]);
      assert.equal(await table(page).locator(".start-differs").count(), 4);
      assert.equal(await row(page, "25/12/2025").locator(".start-differs").count(), 0);
      assert.deepEqual(await cells(page, "Attempts"), ["", "1", "2"]);
      assert.deepEqual(await cells(page, "Time"), ["", "31 min", "36 min"]);
      assert.deepEqual(await cells(page, "Assumed"), ["", "skips rows with no amount", "none"]);
      await page.getByText("53 of 53 passed").first().waitFor({ state: "attached" });
    }));

  test("go through the files, and a decided one shows the choice", () =>
    compared(
      done({
        ...SAMPLE,
        files: [
          { path: CSV.path, taken: "b" },
          { path: OTHER, taken: null },
        ],
      }),
      async (view, page) => {
        await page.getByText("Conflict 1 of 2").waitFor();
        await page.getByText("Claude Code chosen").waitFor();
        assert.ok(await button(page, "Previous file").isDisabled());
        await button(page, "Next file").click();
        assert.deepEqual(await proOf(view, "compared"), { run: CSV.run, path: OTHER });
        const asked = await askedFor(view, "app.compare", 2);
        assert.equal(asked.at(-1).path, OTHER);
        await page.getByText("Conflict 2 of 2").waitFor();
        assert.ok(await button(page, "Next file").isDisabled());
        assert.equal(await page.getByText("chosen").count(), 0);
      },
    ));

  test("are there with what the request says while the examples run", () =>
    compared({ never: true }, async (view, page) => {
      await page.getByRole("status").filter({ hasText: "Running the examples…" }).waitFor();
      assert.equal(await table(page).getByRole("columnheader").count(), 3);
    }));

  test("have the words of their agents, with the marks in them drawn", () =>
    compared({ never: true }, async (view, page) => {
      const { requests } = await page.evaluate(() => window.harness.sample.state);
      const says = "Reads `dd/mm` first";
      const marked = requests.map((one) =>
        one.kind === "conflict"
          ? {
              ...one,
              detail: { ...one.detail, sides: one.detail.sides.map((side) => ({ ...side, says })) },
            }
          : one,
      );
      await view.put({ requests: marked });
      const words = table(page).getByRole("columnheader").locator("small");
      await words.locator("code").first().waitFor();
      assert.deepEqual(await words.locator("code").allInnerTexts(), ["dd/mm", "dd/mm"]);
      assert.deepEqual(await words.allInnerTexts(), ["Reads dd/mm first", "Reads dd/mm first"]);
    }));

  test("have what their agents assumed, with the marks in it drawn", () => {
    const assumed = ["Skips rows without `amount`"];
    const sides = SAMPLE.sides.map((side) => ({ ...side, assumed }));
    return compared(done({ ...SAMPLE, sides }), async (_view, page) => {
      const marked = row(page, "Assumed").locator("code");
      await marked.first().waitFor();
      assert.deepEqual(await marked.allInnerTexts(), ["amount", "amount"]);
      const [, ...both] = await cells(page, "Assumed");
      assert.deepEqual(both, Array(2).fill("Skips rows without amount"));
    });
  });

  test("fill in an example when it comes", () =>
    compared(
      done({
        ...SAMPLE,
        examples: SAMPLE.examples.map((one) => ({ ...one, base: null, sides: [null, null] })),
      }),
      async (view, page) => {
        await row(page, "03/04/2026").waitFor();
        assert.deepEqual(await cells(page, "03/04/2026"), Array(3).fill("not run yet"));
        assert.equal(await table(page).locator(".start-differs").count(), 0);
        await view.answer("app.compare", done(SAMPLE));
        const runs = answerOf(TWO, "coderun.list").runs.map((run) => ({ ...run, seq: 9 }));
        await view.answer("coderun.list", done({ runs }));
        const { id, text, ...rest } = answerOf(TWO, "app.events", {
          project: "w-expense-cli",
          since: 0,
        }).events.at(-1);
        await view.happen([{ ...rest, text, id }]);
        await table(page).locator(".start-differs").first().waitFor();
        assert.equal((await cells(page, "03/04/2026"))[1], "2026-04-03");
      },
    ));

  test("scroll sideways when there are four, the names stay", () =>
    compared(
      done({
        ...SAMPLE,
        sides: [...SAMPLE.sides, ...SAMPLE.sides].map((side, i) => ({ ...side, agent: "abcd"[i] })),
        examples: SAMPLE.examples.map((one) => ({ ...one, sides: [...one.sides, ...one.sides] })),
      }),
      async (view, page) => {
        await row(page, "Time").waitFor();
        const wide = await table(page).evaluate((box) => box.scrollWidth - box.clientWidth);
        assert.ok(wide > 200, `${wide}`);
        const name = row(page, "Time").getByRole("rowheader");
        const { x } = await name.boundingBox();
        await table(page).focus();
        await table(page).evaluate((box) => (box.scrollLeft = 200));
        assert.equal((await name.boundingBox()).x, x);
      },
    ));

  test("are those of the newer copies once the result is checked again", () =>
    compared(done(SAMPLE), async (view) => {
      await askedFor(view, "app.compare");
      const again = { state: "blocked", block: "mergeConflict" };
      await view.answer("coderun.list", done(checkedAgain(CSV.run, again, TWO)));
      await view.put({});
      const asked = await askedFor(view, "app.compare", 2);
      assert.deepEqual(asked.at(-1), { run: `${CSV.run}-2`, path: CSV.path });
    }));

  test("say why there is nothing to compare", () =>
    compared(refused("This Run has no such conflict."), async (view, page) => {
      await page.getByText("This Run has no such conflict.").first().waitFor();
    }));
});
