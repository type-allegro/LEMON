// Controls of the approved screens of Pro that no other suite presses: each is pressed as a person
// does it, and what comes of it is there (docs/desktop.md sections 12.2 to 12.10 and 14.1).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { LISTED } from "../changes/table.ts";
import {
  answerOf,
  askedFor,
  button,
  CSV,
  done,
  PROJECT,
  proOf,
  until,
  windows,
} from "./window.mjs";

const inWindow = windows();
const STORE = "src/io/store.mjs";
const OTHER = "src/io/dates.mjs";
const dialog = (page, name) => page.getByRole("dialog", { name });
const gone = (page) => page.getByRole("dialog").waitFor({ state: "detached" });
const instruction = (page) => page.getByRole("textbox", { name: "What should change?" });
const inTree = (page) =>
  page
    .locator(".tree [role=treeitem]")
    .filter({ hasText: /^store\.mjs/ })
    .first();

describe("a file", { concurrency: 4 }, () => {
  test("what was decided on it opens that decision", () =>
    inWindow({ address: "pro:reach" }, async (view, page) => {
      await view.pro("selectFile", STORE);
      const value = "Amounts are whole cents, never decimals.";
      await page
        .getByRole("list", { name: "Decided" })
        .getByRole("button", { name: value })
        .click();
      await page.getByRole("tab", { name: "Decisions", selected: true }).waitFor();
      const [{ decisions }] = [answerOf("pro:reach", "journal.decisions")];
      const { id } = decisions.find((one) => value.startsWith(one.value));
      assert.deepEqual(await proOf(view, "selected"), { kind: "decision", id });
      const rows = page.getByRole("table", { name: "Decisions" }).getByRole("row");
      await rows.filter({ hasText: "Amounts are whole cents" }).waitFor();
    }));

  for (const [entry, agents] of [
    ["Claude Code", [{ tool: "claude-code" }]],
    ["Codex", [{ tool: "codex" }]],
    ["Both, a copy each", [{ tool: "claude-code" }, { tool: "codex" }]],
  ])
    test(`its menu gives a task on it to ${entry}`, () =>
      inWindow({ answers: { "coderun.start": done({ id: "run-new" }) } }, async (view, page) => {
        await inTree(page).click({ button: "right" });
        await page.getByRole("menuitem", { name: "Give a task" }).click();
        await page.getByRole("menuitem", { name: entry }).click();
        await button(dialog(page, "New task"), entry).waitFor();
        assert.equal(await instruction(page).inputValue(), `${STORE}: `);
        await page.keyboard.type("keep the old months");
        await button(page, "Start").click();
        const [{ command, ...asked }] = await askedFor(view, "coderun.start");
        const task = `${STORE}: keep the old months`;
        assert.deepEqual(asked, { workspace: PROJECT, task, title: task, agents });
      }));

  test("a press on it in the map with names selects it, by its square and by its name", () =>
    inWindow({ address: "pro:far", asks: ["flow.graph"] }, async (view, page) => {
      for (const kind of [".map-squares > i[data-path]", ".map-name[data-path]"]) {
        const one = page.locator(`.map-at-names ${kind}`).first();
        const path = await one.getAttribute("data-path");
        // Below its name a file at work has the squares of the others, and what is done to it.
        await one.click({ position: { x: 2, y: 2 } });
        await until(view, "selected", (now) => now?.kind === "file" && now.path === path);
      }
    }));
});

describe("the finder", { concurrency: 4 }, () => {
  const find = async (page, name) => {
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("store");
    await page.getByRole("option", { name }).first().click();
  };

  test("gives a task on the file", () =>
    inWindow({}, async (_view, page) => {
      await find(page, /^Give a task on store\.mjs/);
      await dialog(page, "New task").waitFor();
      assert.equal(await instruction(page).inputValue(), `${STORE}: `);
    }));

  test("a function selects its file", () =>
    inWindow({}, async (view, page) => {
      await find(page, /^readMonth\(\)/);
      const selected = await until(view, "selected", (one) => one?.kind === "file");
      assert.equal(selected.path, STORE);
      await gone(page);
    }));
});

describe("two versions", { concurrency: 4 }, () => {
  const compared = (change, run) => {
    const answer = done({ ...answerOf("pro:two", "app.compare", CSV), ...change });
    const options = { address: "pro:two", answers: { "app.compare": answer } };
    return inWindow(options, async (view, page) => {
      await view.pro("openCompare", CSV);
      await page.getByRole("tab", { name: "csv.mjs", selected: true }).waitFor();
      await run(view, page);
    });
  };

  test("the cross of the tab closes it", () =>
    compared({}, async (view, page) => {
      await button(page, "Close csv.mjs").click();
      await page.getByRole("tab", { name: "csv.mjs" }).waitFor({ state: "detached" });
      await page.getByRole("tab", { name: "Map", selected: true }).waitFor();
      assert.equal(await proOf(view, "compared"), null);
    }));

  test("the arrow goes back to the file before", () => {
    const files = [CSV.path, OTHER].map((path) => ({ path, taken: null }));
    return compared({ files }, async (view, page) => {
      await button(page, "Next file").click();
      await until(view, "compared", (one) => one?.path === OTHER);
      await button(page, "Previous file").click();
      await until(view, "compared", (one) => one?.path === CSV.path);
      assert.ok(await button(page, "Previous file").isDisabled());
    });
  });
});

describe("a dialog that is left", { concurrency: 4 }, () => {
  const APPLY = { kind: "apply", run: CSV.run };
  const TASK = { kind: "task" };
  const UNDO = { kind: "undo", target: LISTED };
  const changing = ["coderun.approve", "coderun.start", "session.start", "revert.apply"];

  for (const [address, name, what, way] of [
    ["pro:apply", "Apply to main", APPLY, "Cancel"],
    ["pro:apply", "Apply to main", APPLY, "Close"],
    ["pro:task", "New task", TASK, "Cancel"],
    ["pro:task", "New task", TASK, "Close"],
    ["pro:undo", "Undo preview", UNDO, "Cancel"],
    ["pro:undo", "Undo preview", UNDO, "Close"],
  ])
    test(`${name}: ${way} changes nothing`, () =>
      inWindow({ address }, async (view, page) => {
        const requests = await page.locator(".asks article[data-request]").count();
        await view.pro("openDialog", what);
        await dialog(page, name).waitFor();
        if (what === TASK) await instruction(page).fill("Sort the list by date");
        await button(dialog(page, name), way).click();
        await gone(page);
        for (const method of changing) assert.deepEqual(await view.calls(method), [], method);
        assert.equal(await page.locator(".asks article[data-request]").count(), requests);
      }));
});

describe("an empty window", { concurrency: 4 }, () => {
  for (const [agent, command] of [
    ["Claude Code", "/lemon app"],
    ["Codex", "$lemon app"],
  ])
    test(`copies how ${agent} calls LEMON`, () =>
      inWindow({ address: "pro:first", asks: [] }, async (view, page) => {
        await button(page, `Copy ${command}`).click();
        const [copied] = await view.acts("copy");
        assert.equal(copied.text, command);
      }));
});
