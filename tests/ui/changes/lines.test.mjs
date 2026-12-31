// The lines of a set in the centre (docs/desktop.md section 12.7), a copy of a Run that goes on
// (12.10), and the history of a file.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { at } from "../drafts.ts";
import { COPY } from "../keys.ts";
import {
  button,
  coded,
  file,
  heads,
  headsOf,
  lines,
  listOf,
  openSet,
  sets,
  textOf,
  windows,
} from "./window.mjs";

const inWindow = windows();
const bar = (page) => page.getByRole("toolbar", { name: "Changed lines" });
const top = (page) =>
  lines(page)
    .locator(".ui-virtual")
    .evaluate((box) => box.scrollTop);
const NUMBERED = Array.from({ length: 200 }, (_, i) => `const n${i + 1} = ${i + 1};`);
const LONG = [NUMBERED, NUMBERED.with(49, "fifty();").with(149, "more();")].map((all) =>
  all.join("\n"),
);

/** The tab with one set of these files, each with its texts. */
const withFiles = (files, change) => ({
  answers: { "changes.list": listOf(...files), "changes.file": change },
});

describe("the lines", { concurrency: 4 }, () => {
  test("the bar stays while the files scroll, and the way they stand is kept", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      assert.match(await bar(page).innerText(), /Add monthly budget limits/);
      const place = await bar(page).boundingBox();
      await lines(page)
        .locator(".ui-virtual")
        .evaluate((box) => box.scrollBy(0, 200));
      assert.deepEqual(await bar(page).boundingBox(), place);
      await page.getByRole("radio", { name: "Side by side" }).check();
      await lines(page).locator(".code-pair").first().waitFor();
      // Another set, another tab and back: it is still so.
      await view.pro("openChanges", "step:bench");
      await heads(page).filter({ hasText: "store.mjs" }).waitFor();
      await view.pro("chooseTab", "map");
      await view.pro("chooseTab", "changes");
      await lines(page).locator(".code-pair").first().waitFor();
      assert.equal(await page.getByRole("radio", { name: "Side by side" }).isChecked(), true);
    }));

  test("each file has its path, its numbers and why it was changed", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      const [first, second] = await headsOf(page);
      assert.match(first, /^src\/commands\/add\.mjs \+5 −1 Warns after saving, .*[^.] Undo$/);
      assert.match(second, /^src\/budget\.mjs \+14 /);
      const scope = { task: "step:budget", since: at(0) };
      for (const method of ["changes.list", "changes.file"])
        assert.deepEqual((await view.calls(method)).at(-1).scope, scope);
    }));

  test("up and down go from change to change, and the editor opens there", () =>
    inWindow(
      withFiles([file("src/long.mjs")], textOf("src/long.mjs", ...LONG)),
      async (view, page) => {
        await openSet(view, "step:budget");
        const now = () => lines(page).locator(".code-at").innerText();
        await button(bar(page), "Next change").click();
        assert.match(await now(), /n50 = 50/);
        await button(bar(page), "Next change").press("Enter");
        assert.match(await now(), /n150 = 150/);
        await button(bar(page), "Next change").click();
        assert.match(await now(), /n150 = 150/);
        await page.locator("[aria-live=polite]", { hasText: "src/long.mjs, line 150" }).waitFor();
        await button(bar(page), "Open in editor").click();
        const { path, line } = (await view.acts("edit")).at(-1);
        assert.deepEqual({ path, line }, { path: "src/long.mjs", line: 150 });
        await button(bar(page), "Previous change").click();
        assert.match(await now(), /n50 = 50/);
      },
    ));

  test("unchanged lines are folded, a click or Enter opens them, and what is on screen stays", () =>
    inWindow(
      withFiles([file("src/long.mjs")], textOf("src/long.mjs", ...LONG)),
      async (view, page) => {
        await openSet(view, "step:budget");
        const folds = lines(page).getByRole("button", { name: /^Show \d+ unchanged/ });
        assert.deepEqual(await folds.evaluateAll((all) => all.map((one) => one.ariaLabel)), [
          "Show 46 unchanged lines",
          "Show 93 unchanged lines",
          "Show 47 unchanged lines",
        ]);
        await folds.nth(1).press("Enter");
        await lines(page).getByText("n60 = 60;").waitFor();
        assert.equal(await folds.count(), 1);
        // The keys go on in the lines.
        assert.equal(
          await lines(page)
            .locator(".ui-virtual")
            .evaluate((box) => box === document.activeElement),
          true,
        );
        const line = lines(page).getByText("n50 = 50;");
        await lines(page)
          .locator(".ui-virtual")
          .evaluate((box) => box.scrollTo(0, 60));
        // The view hears of the scrolling with the next picture, and holds the place it knows.
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        const before = (await line.boundingBox()).y;
        await folds.first().evaluate((one) => one.click());
        await page.waitForFunction(() => document.querySelector(".ui-virtual").scrollTop > 500);
        assert.ok(Math.abs((await line.boundingBox()).y - before) < 1);
      },
    ));

  test("a copied part has the text alone, also of lines that are not drawn any more", () =>
    inWindow(
      withFiles([file("src/long.mjs")], textOf("src/long.mjs", ...LONG)),
      async (view, page) => {
        await openSet(view, "step:budget");
        await page.evaluate(() =>
          document.addEventListener("copy", (event) => {
            window.copied = event.clipboardData.getData("text/plain");
          }),
        );
        const line = (text) => lines(page).getByText(text).first();
        const boxOf = async (text) => await line(text).boundingBox();
        const [from, to] = [await boxOf("n48 = 48;"), await boxOf("n52 = 52;")];
        await page.mouse.move(from.x + 1, from.y + 8);
        await page.mouse.down();
        await page.mouse.move(to.x + 300, to.y + 8, { steps: 5 });
        await page.mouse.up();
        await page.keyboard.press(COPY);
        assert.deepEqual((await page.evaluate(() => window.copied)).split("\n"), [
          ...["const n48 = 48;", "const n49 = 49;", "const n50 = 50;", "fifty();"],
          ...["const n51 = 51;", "const n52 = 52;"],
        ]);
        // From the first change to one far below it, with everything folded opened between them.
        await lines(page).getByRole("button", { name: "Show 93 unchanged lines" }).click();
        // A press on what is selected would drag it.
        await page.mouse.click(from.x + 500, from.y + 8);
        await page.mouse.move(from.x + 1, from.y + 8);
        await page.mouse.down();
        await page.mouse.move(from.x + 300, from.y + 100, { steps: 3 });
        await page.mouse.wheel(0, 2150);
        await line("more();").waitFor();
        const end = await boxOf("more();");
        await page.mouse.move(end.x + 300, end.y + 8, { steps: 5 });
        await page.mouse.up();
        assert.equal(await line("n48 = 48;").count(), 0);
        await page.keyboard.press(COPY);
        const all = (await page.evaluate(() => window.copied)).split("\n");
        assert.equal(all[0], "const n48 = 48;");
        assert.equal(all.at(-1), "more();");
        assert.equal(all.length, 150 - 48 + 1 + 2);
      },
    ));

  test("side by side only the side is copied where the selection begins", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      await page.getByRole("radio", { name: "Side by side" }).check();
      await page.evaluate(() =>
        document.addEventListener("copy", (event) => {
          window.copied = event.clipboardData.getData("text/plain");
        }),
      );
      const right = lines(page).locator('.code-half[data-side="after"]');
      const from = await right.filter({ hasText: "await append" }).boundingBox();
      const to = await right.filter({ hasText: "return console.log" }).boundingBox();
      await page.mouse.move(from.x + 66, from.y + 8);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width - 4, to.y + 8, { steps: 5 });
      await page.mouse.up();
      await page.keyboard.press(COPY);
      const copied = await page.evaluate(() => window.copied);
      assert.match(copied, /await append.*\n.*const left = .*\n.*return console\.log/);
      assert.doesNotMatch(
        copied,
        /console\.log\("Added\."\);$/m.source.length ? /^\s*console\.log\("Added\."\);\n/m : /x/,
      );
    }));

  test("new, deleted, renamed, binary and unchanged files say what they are", () =>
    inWindow({}, async (view, page) => {
      const show = async (more, before, after) => {
        const now = file("src/a.mjs", { ...more, head: Math.random() });
        await view.answer("changes.list", listOf(now));
        await view.answer("changes.file", {
          result: { ...now, baseText: before, headText: after },
        });
        await view.pro("openChanges", "step:rename");
        await view.pro("openChanges", "step:budget");
        await page.waitForFunction(
          () => !/Loading/.test(document.querySelector(".code-view")?.textContent ?? "Loading"),
        );
        return (await lines(page).innerText()).replace(/\s+/g, " ");
      };
      assert.match(await show({ status: "added" }, null, "one\n"), /@@ -0,0 \+1,1 @@ New file/);
      assert.match(await show({ status: "deleted" }, "one\n", null), /@@ -1,1 \+0,0 @@ Deleted/);
      assert.match(await show({ status: "renamed" }, "one\n", "two\n"), /Renamed/);
      assert.match(await show({ status: "modified" }, null, null), /Binary or larger than 2 MB/);
      assert.match(await show({ status: "modified" }, null, "one"), /was not recorded/);
      assert.match(await show({ status: "modified" }, "a\r\n", "a\n"), /No line changed/);
      assert.match(await show({ status: "added" }, null, ""), /New file\. Empty/);
    }));

  test("a file that is gone says why and is asked for again", () =>
    inWindow(
      withFiles([file("src/a.mjs")], { error: { kind: "notFound", message: "The file is gone." } }),
      async (view, page) => {
        await view.pro("openChanges", "step:budget");
        await lines(page).getByText("The file is gone.").waitFor();
        await view.answer("changes.file", textOf("src/a.mjs", "one", "two"));
        await button(lines(page), "Try again").click();
        await lines(page).getByText("two").waitFor();
      },
    ));

  test("while the host is away the lines stay and the undo is off", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      const undo = lines(page).getByRole("button", { name: "Undo src/commands/add.mjs" });
      assert.equal(await undo.isEnabled(), true);
      await view.send({ type: "host", host: { state: "starting" } });
      await page.waitForFunction(() => document.querySelector(".code-head button").disabled);
      assert.equal((await lines(page).getByText("budgetLeft").count()) > 0, true);
      assert.equal(await button(page, "Undo all…").isEnabled(), false);
    }));

  test("what cannot be undone says why, and what was undone when", () =>
    inWindow(
      withFiles(
        [
          file("a.mjs", { revertable: coded("There is no version to go back to.") }),
          file("b.mjs", { reverted: { event: 5, at: at(861) }, revertable: coded("Undone") }),
        ],
        textOf("a.mjs", "one", "two"),
      ),
      async (view, page) => {
        await openSet(view, "step:budget");
        const [first, second] = await headsOf(page);
        assert.match(first, /There is no version to go back to\.$/);
        assert.match(second, /Undone at 14:21$/);
      },
    ));
});

describe("a copy of running work", { concurrency: 4 }, () => {
  test("has its own version of each file, says which copy it is, and has no undo", () =>
    inWindow({ address: "pro:ask" }, async (view, page) => {
      await openSet(view, "step:csv", undefined, { run: "run-csv", letter: "b" });
      assert.match(
        (await bar(page).innerText()).replace(/\s+/g, " "),
        /CSV import dates Copy csv-claude/,
      );
      const all = await headsOf(page);
      assert.equal(all.length, 1);
      assert.match(all[0], /^src\/io\/csv\.mjs/);
      assert.equal(await page.getByRole("button", { name: /^Undo/ }).count(), 0);
      assert.equal(await button(bar(page), "Open in editor").count(), 0);
      assert.deepEqual((await view.calls("changes.list")).at(-1).scope, { run: "run-csv" });
      const mine = await lines(page).innerText();
      await openSet(view, "step:csv", undefined, { run: "run-csv", letter: "a" });
      await heads(page).filter({ hasText: "dates.mjs" }).waitFor();
      assert.notEqual(await lines(page).innerText(), mine);
    }));
});

describe("the history of a file", { concurrency: 4 }, () => {
  const path = "src/io/store.mjs";
  const DAY = 24 * 3600_000;
  test("has every set of the last days with its lines, and leads back to the day", () =>
    inWindow({}, async (view, page) => {
      const [now] = await page.evaluate(async (path) => {
        const scope = { paths: [path] };
        const params = { workspace: "w-expense-cli", scope };
        return (await window.lemonade.call("changes.list", params)).result.files;
      }, path);
      const yesterday = { since: at(0) - DAY, until: at(0) - 1 };
      const [edit] = now.edits;
      const older = { ...edit, event: 7, at: at(600) - DAY, instruction: "Read it faster. Now." };
      await view.answer("changes.list", listOf({ ...now, edits: [edit, older] }));
      await view.answer(
        `app.changes ${JSON.stringify({ project: "w-expense-cli", ...yesterday })}`,
        {
          result: {
            sets: [
              {
                ...{ task: "prompt:9100", run: null, at: older.at, agents: ["cursor"] },
                ...{ files: [{ path, status: "modified", added: 3, removed: 2 }], reverted: false },
              },
            ],
            files: [],
          },
        },
      );
      const file = {
        workspace: "w-expense-cli",
        scope: { task: "prompt:9100", ...yesterday },
        path,
      };
      await view.answer(`changes.file ${JSON.stringify(file)}`, {
        result: { ...now, edits: [older], added: 3, removed: 2, baseText: "a", headText: "b" },
      });
      await view.pro("openHistory", path);
      await lines(page).getByRole("button", { name: /^Undo/ }).nth(1).waitFor();
      assert.equal(await sets(page).locator("[aria-current]").count(), 0);
      const [first, second] = await headsOf(page);
      assert.match(first, /^Speed up report for 5 years \+9 −3 .* 14:22 Undo$/);
      assert.match(second, /^Read it faster \+3 −2 .* Dec \d+ 10:00 Undo$/);
      assert.match(await bar(page).innerText(), /src\/io\/store\.mjs/);
      assert.equal(
        (await view.calls("changes.list")).some(({ scope }) => scope.paths?.[0] === path),
        true,
      );
      await button(bar(page), "Back to the changes of the day").click();
      await sets(page).waitFor();
      assert.match(await bar(page).innerText(), /Shorter README examples/);
    }));

  test("of an earlier time ends there and has no undo", () =>
    inWindow({}, async (view, page) => {
      await view.pro("showAt", at(850));
      await view.pro("openHistory", path);
      await page.getByText("No recorded change of this file").waitFor();
      await view.pro("showAt", at(863));
      await heads(page).first().waitFor();
      assert.equal(await page.getByRole("button", { name: /^Undo/ }).count(), 0);
    }));
});

describe("a narrow window", { concurrency: 4 }, () => {
  const size = { width: 480, height: 900 };
  test("has the sets in the menu of the bar", () =>
    inWindow({ size }, async (view, page) => {
      await openSet(view, "step:budget");
      assert.equal(await sets(page).count(), 0);
      await bar(page)
        .getByRole("button", { name: /Add monthly budget limits/ })
        .click();
      const rows = page.getByRole("menuitemcheckbox");
      assert.equal(await rows.count(), 6);
      await rows.filter({ hasText: "Speed up report" }).click();
      await heads(page).filter({ hasText: "store.mjs" }).waitFor();
    }));

  test("fits: no part is wider than it, and a long line is read by scrolling aside", () =>
    inWindow({ size }, async (view, page) => {
      await openSet(view, "step:budget");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 480);
      const box = lines(page).locator(".ui-virtual");
      await box.evaluate((one) => one.scrollTo(200, 0));
      assert.ok((await box.evaluate((one) => one.scrollLeft)) > 100);
      const undo = await lines(page).getByRole("button", { name: /^Undo/ }).first().boundingBox();
      assert.ok(undo.x > 0 && undo.x + undo.width <= 480);
      assert.equal(await top(page), 0);
    }));
});
