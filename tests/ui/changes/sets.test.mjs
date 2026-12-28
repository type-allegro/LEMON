// The sets of a day at the left of the changes (docs/desktop.md section 12.7) and what a set is
// about at the right.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { at } from "../drafts.ts";
import { answerOf } from "../start/window.mjs";
import { button, coded, headsOf, heads, openSet, sets, windows } from "./window.mjs";

const inWindow = windows();
const rows = async (page) =>
  (await sets(page).locator(".set-head").allInnerTexts()).map((text) => text.split(/\s*\n\s*/));
const titles = async (page) => (await rows(page)).map(([title]) => title);
const chosen = (page) => sets(page).locator("[aria-current]");
const side = (page) => page.locator(".set-about");
const section = (page, name) =>
  side(page).locator(".ui-section", { has: page.getByRole("heading", { name }) });
const set = (task, more = {}) => ({
  ...{ task, run: null, at: at(870), agents: ["codex"], reverted: false },
  files: [{ path: "src/a.mjs", status: "modified", added: 1, removed: 0 }],
  ...more,
});

/** An edit that says that something changed: the sets are asked for again. */
const EDITED = {
  ...{ id: 9001, at: at(872), until: at(872), call: null, actor: "person", subagent: null },
  ...{ kind: "edit", ok: true, text: coded("package.json"), files: ["package.json"] },
  ...{ created: [], deleted: [], lines: null, tests: null, step: null, prompt: null },
};

describe("the sets", { concurrency: 4 }, () => {
  test("each says who, when and which file, or how many", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      const all = await rows(page);
      assert.deepEqual(all[0], ["Shorter README examples", "14:30", "README.md", "−5"]);
      assert.deepEqual(all[1], ["Add monthly budget limits", "14:27"]);
      assert.deepEqual(all[4].slice(2), ["2 files", "+7 −2"]);
      // The chosen one names each of its files.
      const files = sets(page).locator("button.set-file");
      assert.deepEqual(await files.locator("code").allInnerTexts(), ["budget.mjs", "add.mjs"]);
    }));

  test("choosing one shows its lines and what it is about; a file of it comes to the top", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      await page.getByText("Speed up report for 5 years").first().click();
      await heads(page).filter({ hasText: "store.mjs" }).waitFor();
      assert.equal(
        await side(page).getByRole("heading", { level: 1 }).innerText(),
        (await titles(page))[2],
      );
      await page.getByRole("button", { name: /Add monthly budget limits/ }).click();
      await sets(page)
        .getByRole("button", { name: /budget\.mjs/ })
        .click();
      await page.waitForFunction(() => {
        const box = document.querySelector(".code-view .ui-virtual");
        const head = [...document.querySelectorAll(".code-head")].find((one) =>
          one.textContent.includes("src/budget.mjs"),
        );
        if (!box || !head) return false;
        const below = head.getBoundingClientRect().top - box.getBoundingClientRect().top;
        const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
        return box.scrollTop > 0 && (Math.abs(below) < 2 || atEnd);
      });
    }));

  test("the arrow keys go through the sets and their files, Enter chooses", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      await chosen(page).focus();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await heads(page).filter({ hasText: "store.mjs" }).waitFor();
      assert.match(await chosen(page).innerText(), /Speed up report for 5 years/);
      // The focus stays on the row that was pressed.
      assert.equal(await chosen(page).evaluate((row) => row === document.activeElement), true);
    }));

  test("a task with an applied Run and edits of its own has two sets with the scopes of each", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      const both = [set("step:csv"), set("step:csv", { run: "run-csv", at: at(860) })];
      await view.answer("app.changes", { result: { sets: both, files: [] } });
      await view.happen([EDITED]);
      await page.waitForFunction(() => document.querySelectorAll(".set").length === 2);
      await sets(page).locator(".set-head").nth(1).click();
      await page.waitForFunction(() =>
        window.harness.log.some(
          ({ method, params }) => method === "changes.list" && params.scope.run,
        ),
      );
      await sets(page).locator(".set-head").nth(0).click();
      assert.equal(await sets(page).locator(".set-on").count(), 1);
      const scopes = (await view.calls("changes.list")).map(({ scope }) => scope);
      assert.ok(scopes.some(({ task, since }) => task === "step:csv" && since === at(0)));
      assert.ok(scopes.some(({ run }) => run === "run-csv"));
    }));

  test("one that was taken back whole says so and has nothing to undo", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      const { sets: all } = await made(view);
      const back = all.map((one) => ({ ...one, reverted: one.task === "step:budget" }));
      await view.answer("app.changes", { result: { sets: back, files: [] } });
      await view.happen([EDITED]);
      await sets(page).getByText("Undone").waitFor();
      assert.equal(await sets(page).getByText("Undone").count(), 1);
      assert.equal(await button(side(page), "Undo all…").count(), 0);
    }));

  test("the filter shows one agent or the person's own edits", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      const filter = async (name) => {
        await page.getByRole("button", { name: /^Filter/ }).click();
        await page.getByRole("menuitemcheckbox", { name, exact: true }).click();
      };
      await filter("Codex");
      assert.deepEqual(await titles(page), ["Speed up report for 5 years"]);
      assert.equal(await page.getByRole("button", { name: "Filter: Codex" }).count(), 1);
      await filter("Your own edits");
      assert.deepEqual(await titles(page), ["Your own edits"]);
      await filter("Everything");
      assert.equal((await titles(page)).length, 6);
      const agents = page.getByRole("menuitemcheckbox");
      await page.getByRole("button", { name: "Filter the changes" }).click();
      assert.deepEqual(await agents.allInnerTexts(), [
        ...["Everything", "Claude Code", "Codex", "Cursor", "Your own edits"],
      ]);
    }));

  test("the three dots open every file of the chosen set in the editor", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      await button(page, "More for the changes").click();
      await page.getByRole("menuitem", { name: "Open all in editor" }).click();
      const opened = await view.acts("edit");
      assert.deepEqual(opened.map(({ path }) => path).sort(), [
        ...["src/budget.mjs", "src/commands/add.mjs"],
      ]);
    }));

  test("an earlier time has its own sets, no undo, and the way back to today", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      await view.pro("showAt", at(866));
      await page.getByText("Changes until 14:26").first().waitFor();
      await page.waitForFunction(
        () => !document.querySelector(".set-on time")?.textContent.includes("27"),
      );
      assert.equal(await page.getByRole("button", { name: /^Undo/ }).count(), 0);
      const asked = (await view.calls("app.changes")).filter(({ until }) => until !== undefined);
      const { since, until } = asked.at(-1);
      assert.equal(since, at(0));
      assert.ok(until <= at(866));
      const scopes = (await view.calls("changes.list")).map(({ scope }) => scope);
      assert.equal(scopes.at(-1).until, until);
      await button(page, "More for the changes").click();
      const days = page.getByRole("menuitemcheckbox");
      assert.deepEqual(await days.allInnerTexts(), ["Today", "14:26"]);
      await days.first().click();
      await page.getByText("Changes today").first().waitFor();
    }));

  test("a day without changes says so, also in the centre", () =>
    inWindow({ address: "pro:empty" }, async (view, page) => {
      await view.pro("chooseTab", "changes");
      await page.getByText("No changes today").nth(1).waitFor();
      await view.pro("showAt", at(500));
      await page.getByText("No changes until then").first().waitFor();
    }));

  test("the host's reason stands there when it refuses, and it is asked again", () =>
    inWindow(
      {
        answers: {
          "app.changes": { error: { kind: "failed", message: "The journal is locked." } },
        },
      },
      async (view, page) => {
        await view.pro("chooseTab", "changes");
        await page.getByText("The journal is locked.").first().waitFor();
        await view.answer("app.changes", { result: { sets: [set("step:csv")], files: [] } });
        await button(page, "Try again").first().click();
        await sets(page).getByText("CSV import dates").waitFor();
      },
    ));
});

const made = (view) =>
  view.page.evaluate(
    async () =>
      (await window.lemonade.call("app.changes", { project: "w-expense-cli", since: 0 })).result,
  );

describe("what a set is about", { concurrency: 4 }, () => {
  test("its instruction, what it reaches, its checks and what was assumed", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget", "src/commands/add.mjs");
      await section(page, "Assumed").waitFor();
      assert.match(await side(page).innerText(), /Claude Code, 14:27/);
      assert.match(
        await section(page, "Your instruction").innerText(),
        /Add a monthly limit per category/,
      );
      assert.equal(
        await section(page, "Your instruction").locator("code").innerText(),
        "expense add",
      );
      // What a person types has the sign of a terminal.
      assert.match(await section(page, "Reaches").innerText(), /expense add/);
      assert.equal(await section(page, "Reaches").locator(".lucide-terminal").count(), 1);
      assert.match(await section(page, "Checks").innerText(), /None since this change/);
      const asked = (await view.calls("flow.impact")).at(-1);
      assert.deepEqual(asked.paths.toSorted(), ["src/budget.mjs", "src/commands/add.mjs"]);
      // The other assumption of the day is Codex's, in another task.
      const assumed = section(page, "Assumed").getByRole("button");
      assert.equal(await assumed.count(), 1);
      await assumed.click();
      await page.getByRole("tab", { name: /Decisions/, selected: true }).waitFor();
    }));

  test("the marks of an agent are drawn in what it assumed", () => {
    const { decisions, ...rest } = answerOf("pro:changes", "journal.decisions");
    const marked = decisions.map((one) => ({ ...one, value: "Keeps `spent` in cents." }));
    const answers = { "journal.decisions": { result: { ...rest, decisions: marked } } };
    return inWindow({ answers }, async (view, page) => {
      await openSet(view, "step:budget", "src/commands/add.mjs");
      const assumed = section(page, "Assumed").getByRole("button");
      assert.equal(await assumed.innerText(), "Keeps spent in cents");
      assert.equal(await assumed.locator("code").innerText(), "spent");
    });
  });

  test("a file that it reaches has the sign of a file", () =>
    inWindow({}, async (view, page) => {
      const { result } = await page.evaluate(() =>
        window.lemonade.call("flow.impact", {
          workspace: "w-expense-cli",
          paths: ["src/budget.mjs"],
        }),
      );
      await view.answer("flow.impact", {
        result: { ...result, commands: [], entries: ["bin/cli.mjs"] },
      });
      await openSet(view, "step:budget", "src/commands/add.mjs");
      const reaches = section(page, "Reaches");
      await reaches.getByText("bin/cli.mjs").waitFor();
      assert.equal(await reaches.locator(".lucide-file").count(), 1);
      assert.equal(await reaches.locator(".lucide-terminal").count(), 0);
    }));

  test("the checks that ran after its last change", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:json");
      await section(page, "Checks").waitFor();
      assert.match(await section(page, "Checks").innerText(), /52 of 52 passed/);
    }));

  test("a check that nobody told the end of, not one that was refused", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget", "src/commands/add.mjs");
      const checks = section(page, "Checks");
      await checks.getByText("None since this change", { exact: true }).waitFor();
      const ran = { ...EDITED, kind: "check", actor: "claude-code", files: [] };
      await view.happen([
        { ...ran, id: 9002, ok: null },
        { ...ran, id: 9003, ok: false, denied: true },
      ]);
      await checks.getByText("Result unknown", { exact: true }).waitFor();
      assert.equal(await checks.locator(".set-check").getAttribute("data-ok"), null);
    }));

  test("the button opens the file on screen in the editor", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget", "src/commands/add.mjs");
      await button(side(page), "Open in editor").click();
      assert.equal((await view.acts("edit")).at(-1).path, "src/commands/add.mjs");
    }));

  test("an instruction without a plan takes two lines for its name, and all of it stands below", () =>
    inWindow({}, async (view, page) => {
      const words =
        "Write a script that prints how many lines each file given as an argument has, and the sum of all of them. Ask me whether an empty file is printed too, and test it.";
      await view.happen([
        {
          ...{ ...EDITED, id: 9003, kind: "prompt", call: "codex/csv", actor: "codex" },
          ...{ ok: null, files: [], text: coded(words) },
        },
      ]);
      await view.pro("openChanges", "prompt:9003");
      const name = side(page).locator("h1 > span");
      await name.waitFor();
      const lines = await name.evaluate((one) =>
        Math.round(one.clientHeight / parseFloat(getComputedStyle(one).lineHeight)),
      );
      assert.equal(lines, 2);
      const said = (await section(page, "Your instruction").innerText()).replace(/\s+/g, " ");
      assert.ok(said.endsWith(words), said);
      // The name of a step is always whole.
      await view.pro("openChanges", "step:budget");
      await side(page)
        .getByRole("heading", { level: 1, name: "Add monthly budget limits" })
        .waitFor();
      assert.equal(await side(page).locator("[data-brief]").count(), 0);
    }));

  test("a task without changes has only what there is", () =>
    inWindow({}, async (view, page) => {
      await view.pro("openChanges", "step:csv");
      await page.getByText("CSV import dates: no changes").waitFor();
      await section(page, "Your instruction").waitFor();
      for (const name of ["Reaches", "Checks"]) assert.equal(await section(page, name).count(), 0);
      assert.equal(
        await side(page)
          .getByRole("button", { name: /Undo|Open/ })
          .count(),
        0,
      );
      assert.deepEqual(await headsOf(page), []);
    }));
});
