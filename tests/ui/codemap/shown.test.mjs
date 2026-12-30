// What the map says of the files (docs/desktop.md section 12.3): who works where, what changed, what
// a request would change, who uses a file, what the checks covered, the lines, and an earlier time.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { at } from "../drafts.ts";
import { canvas, file, level, until, windows } from "./window.mjs";

const inWindow = windows();
const textOf = async (page, path) =>
  (await file(page, path).innerText())
    .split(/\s*\n\s*/)
    .filter(Boolean)
    .join(" ");
const says = (page, path, text) =>
  until(
    () => textOf(page, path),
    (now) => (typeof text === "string" ? now === text : text.test(now)),
    `${path} says ${text}`,
  );
const only = async (view, ...on) => {
  for (const layer of ["activity", "changes", "reach", "checks"])
    await view.pro("setLayer", layer, on.includes(layer));
};
const box = (page, name) =>
  page.locator(".map-box").filter({ has: page.locator("header code", { hasText: name }) });

describe("the files", { concurrency: 4 }, () => {
  test("say who works, what waits, since when, and what changed", () =>
    inWindow({}, async (view, page) => {
      await says(page, "src/budget.mjs", "A budget.mjs +14 Waiting 2 min");
      await says(page, "src/io/csv.mjs", "csv.mjs Waiting 1 min");
      await says(page, "README.md", "M README.md −5 Editing 6 min");
      await says(page, "bench/report.mjs", "report.mjs Benchmark 4 min");
      const marks = file(page, "src/io/csv.mjs").getByRole("img", { includeHidden: true });
      assert.deepEqual(
        await marks.evaluateAll((all) => all.map((one) => one.getAttribute("aria-label"))),
        ["Codex", "Claude Code"],
      );
      assert.equal(await file(page, "src/budget.mjs").getAttribute("data-tint"), "wait");
      assert.equal(await file(page, "README.md").getAttribute("data-agent"), "cursor");
    }));

  test("say what the open request would change", () =>
    inWindow({ language: "ko" }, async (view, page) => {
      await until(
        () => box(page, "expense-cli").locator("header").innerText(),
        (text) => text.includes("허용하면 변경됨"),
        "the heading",
      );
      assert.equal(await file(page, "package.json").getAttribute("data-tint"), "next");
      await view.put({ requests: [] });
      await until(
        () => file(page, "package.json").getAttribute("data-tint"),
        (tint) => tint === null,
        "nothing is asked",
      );
    }));

  test("have a name on the line of what the task calls", () =>
    inWindow({}, async (view, page) => {
      await page.locator(".map-call", { hasText: "budgetLeft()" }).waitFor();
      await view.pro("selectFile", "src/core/money.mjs");
      assert.ok((await page.locator(".map-call").count()) > 0);
      await view.put({ requests: [] });
      await until(
        () => page.locator(".map-call").count(),
        (count) => count === 0,
        "no lines",
      );
      await view.pro("selectTask", "step:budget");
      await page.locator(".map-call", { hasText: "budgetLeft()" }).waitFor();
    }));

  test("stand plain when no layer is on", () =>
    inWindow({}, async (view, page) => {
      await only(view);
      await says(page, "src/budget.mjs", "budget.mjs");
      assert.equal(await page.locator(".map-row[data-tint]").count(), 0);
      assert.equal(await page.locator(".map-white g").count(), 0);
    }));

  test("change at once with what an agent does", () =>
    inWindow({}, async (view, page) => {
      const { calls } = await page.evaluate(() => window.harness.sample.state);
      const cursor = calls.find(({ agent }) => agent === "cursor");
      const now = await page.evaluate(() => Date.now());
      const event = {
        ...{ id: 900_001, at: now, until: null, call: cursor.id, actor: "cursor", subagent: null },
        ...{ kind: "edit", ok: null, files: ["src/core/money.mjs"], created: [], deleted: [] },
        ...{ lines: null, tests: null, step: null, prompt: null },
        text: { code: "x", args: {}, text: "x" },
      };
      await view.happen([event]);
      await says(page, "src/core/money.mjs", /^money\.mjs Editing \d+ min$/);
      await until(
        () => file(page, "README.md").getAttribute("data-tint"),
        (tint) => tint === null || tint === "changed",
        "the agent went on",
      );
    }));
});

test("a conversation that ended leaves its file, and the others go on", () =>
  inWindow({ address: "pro:calm" }, async (view, page) => {
    await says(page, "src/budget.mjs", /Checks 1 min$/);
    const { calls } = await page.evaluate(() => window.harness.sample.state);
    const now = await page.evaluate(() => Date.now());
    const ended = { state: "ended", ended: { at: now, how: "closed" } };
    await view.put({
      calls: calls.map((call) => (call.agent === "claude-code" ? { ...call, ...ended } : call)),
    });
    await says(page, "src/budget.mjs", "A budget.mjs +14");
    await says(page, "README.md", /Editing 10 min$/);
  }));

describe("the reach", { concurrency: 3 }, () => {
  test("has the names each file uses, and the rest is faint", () =>
    inWindow({ address: "pro:reach" }, async (view, page) => {
      await view.pro("showReach", "src/io/store.mjs");
      await only(view, "reach");
      await says(page, "src/budget.mjs", "budget.mjs readMonth");
      await says(page, "src/commands/add.mjs", "add.mjs append");
      await says(page, "bin/cli.mjs", "cli.mjs indirect");
      assert.equal(await file(page, "src/io/csv.mjs").getAttribute("data-dim"), "true");
      assert.equal(await box(page, "bench").getAttribute("data-dim"), "true");
      assert.equal(await file(page, "src/budget.mjs").getAttribute("data-dim"), null);
      assert.equal(await page.locator(".map-white circle").count(), 5);
    }));

  test("is asked for only while its layer is on", () =>
    inWindow({}, async (view, page) => {
      // The properties of a file ask the same, so they stay closed.
      await view.pro("markFile", "src/io/store.mjs");
      await page.waitForTimeout(100);
      const asked = async () =>
        (await view.calls("flow.uses")).filter(({ paths }) => paths.join() === "src/io/store.mjs");
      assert.equal((await asked()).length, 0);
      await page.getByRole("button", { name: "Reach" }).click();
      await until(asked, ({ length }) => length === 1, "the question");
    }));
});

test("the checks: passed, failed, older than the last change, and none", () =>
  inWindow({ address: "pro:checks" }, async (view, page) => {
    await only(view, "checks");
    await says(page, "src/core/dates.mjs", "dates.mjs 14:33");
    const state = (path) => file(page, path).locator(".map-checked").getAttribute("data-state");
    assert.equal(await state("src/core/dates.mjs"), "passed");
    assert.equal(await state("src/report/totals.mjs"), "failed");
    assert.equal(await state("src/commands/list.mjs"), "stale");
    assert.equal(await file(page, "bin/cli.mjs").locator(".map-checked").count(), 0);
    assert.match(await box(page, "test").innerText(), /52\/53\s+14:33/);
  }));

test("a check that failed with something else has no mark of a pass on the box of the tests", () =>
  inWindow({ address: "pro:checks" }, async (view, page) => {
    const mark = () => box(page, "test").locator(".map-checked").getAttribute("data-state");
    const now = await page.evaluate(() => window.harness.sample.now);
    const run = (id, ok) => ({
      ...{ id, at: now, until: now + id - 900_000, call: null, actor: "person", subagent: null },
      ...{ kind: "check", ok, files: [], created: [], deleted: [], lines: null, step: null },
      ...{ prompt: null, tests: { passed: 60, total: 60 } },
      text: { code: null, args: null, text: "npm test" },
    });
    for (const [id, ok, state] of [
      [900_001, true, "passed"],
      [900_002, false, "failed"],
      // One that nobody told the end of does not count here.
      [900_003, null, "failed"],
      [900_004, true, "passed"],
    ]) {
      await view.happen([run(id, ok)]);
      await until(mark, (seen) => seen === state, `the mark of ${ok}`);
      assert.match(await box(page, "test").innerText(), /60\/60/);
      // The same for a screen reader.
      const tree = page.getByRole("tree", { name: "Map of the code" });
      const said = await tree.getByRole("treeitem").allInnerTexts();
      const tests = said.find((text) => text.startsWith("60 of 60 tests passed at"));
      assert.equal(/, but the check failed$/.test(tests), state === "failed", tests);
    }
  }));

test("the box of the tests says that no result is known, not that they never ran", () =>
  inWindow({ address: "pro:rewind" }, async (view, page) => {
    // Before the first check of the day.
    await view.pro("showAt", at(600));
    await until(
      () => box(page, "test").innerText(),
      (text) => /No result yet/.test(text),
      "the box of the tests",
    );
  }));

describe("an earlier time", { concurrency: 3 }, () => {
  test("shows who worked where then, what came later, and the checks of then", () =>
    inWindow({ address: "pro:rewind" }, async (view, page) => {
      await view.pro("showAt", at(850));
      await says(page, "src/budget.mjs", "budget.mjs from 14:24");
      await says(page, "src/io/csv.mjs", /A copy each 12 min$/);
      await says(page, "src/commands/report.mjs", "report.mjs Reading 2 min");
      await says(page, "src/core/dates.mjs", "dates.mjs Read 14:08");
      assert.match(await box(page, "test").innerText(), /52\/52\s+10:30/);
      assert.equal(await page.locator('.map-box[data-ghost="true"]').count(), 1);
    }));

  test("and coming back shows now", () =>
    inWindow({ address: "pro:rewind" }, async (view, page) => {
      await says(page, "src/budget.mjs", /^A budget\.mjs/);
      const before = await page.locator(".map-world").innerText();
      await view.pro("showAt", at(850));
      await says(page, "src/budget.mjs", "budget.mjs from 14:24");
      await view.pro("showAt", null);
      await until(
        () => page.locator(".map-world").innerText(),
        (text) => text === before,
        "now",
      );
    }));
});

describe("the code", { concurrency: 3 }, () => {
  const open = async (page) => {
    await page.getByRole("radio", { name: "Code" }).click();
    await until(
      () => level(page),
      (now) => now === "code",
      "the level",
    );
    await file(page, "src/budget.mjs").locator(".ui-diff-line").first().waitFor();
  };

  test("has a sheet for each changed file, with the calls between them", () =>
    inWindow({}, async (view, page) => {
      await open(page);
      const text = await file(page, "src/budget.mjs").innerText();
      assert.match(text, /^budget\.mjs\s+\+14\s+Waiting\s+2 min/);
      assert.match(text, /export async function\s*budgetLeft/);
      const names = await page.locator(".map-line mark").allInnerTexts();
      for (const name of ["budgetLeft", "readMonth"]) assert.ok(names.includes(name), name);
      assert.ok((await page.locator(".map-white g").count()) >= 2);
      const asked = await view.calls("changes.file");
      const { since } = asked[0].scope;
      assert.deepEqual(asked[0].scope, { since });
    }));

  test("has what the request would change, from its own lines", () =>
    inWindow({}, async (view, page) => {
      await open(page);
      const sheet = file(page, "package.json");
      assert.match(await sheet.innerText(), /if allowed[\s\S]*"date-fns": "\^4\.1\.0"/);
      assert.equal(await sheet.getAttribute("data-tint"), "next");
      const asked = await view.calls("changes.file");
      assert.equal(asked.filter(({ path }) => path === "package.json").length, 0);
    }));

  test("says when the lines could not be read, and when nothing changed", () =>
    inWindow({}, async (view, page) => {
      const error = { kind: "failed", message: "No" };
      await view.answer("changes.file", { error });
      await page.getByRole("radio", { name: "Code" }).click();
      await page
        .locator(".map-sheet", { hasText: "The lines could not be read" })
        .first()
        .waitFor();
      await view.answer("app.changes", { result: { sets: [], files: [] } });
      await view.put({ requests: [] });
      await view.pro("showAt", at(700));
      await page.getByText("No changed files").waitFor();
      assert.equal(await page.locator(".map-sheet").count(), 0);
    }));

  test("reads only the sheets on the canvas", () => {
    const files = Array.from({ length: 80 }, (_, i) => ({
      ...{ path: `src/many/f${String(i).padStart(2, "0")}.mjs`, status: "modified" },
      ...{ added: 20, removed: 4 },
    }));
    const lines = Array.from({ length: 24 }, (_, i) => `const n${i} = ${i};`).join("\n");
    const answers = {
      "app.changes": { result: { sets: [], files } },
      "changes.file": { result: { baseText: "", headText: lines, edits: [] } },
    };
    return inWindow({ answers }, async (view, page) => {
      await page.getByRole("radio", { name: "Code" }).click();
      await page.locator(".map-sheet .ui-diff-line").first().waitFor();
      await page.waitForTimeout(300);
      const read = new Set((await view.calls("changes.file")).map(({ path }) => path));
      assert.ok(read.size > 0 && read.size < 40, `${read.size} files were read`);
      assert.ok((await page.locator(".map-sheet").count()) < 40);
    });
  });
});

describe("for a screen reader", { concurrency: 3 }, () => {
  test("the map is a list of folders and files with their state and who uses them", () =>
    inWindow({}, async (view, page) => {
      await file(page, "src/budget.mjs").waitFor();
      const tree = page.getByRole("tree", { name: "Map of the code" });
      const folder = tree.getByRole("treeitem", { name: "commands, 4 files" });
      assert.equal(await folder.getAttribute("aria-level"), "1");
      const said = await tree.getByRole("treeitem").allInnerTexts();
      const find = (name) => said.find((text) => text.startsWith(name));
      assert.equal(
        find("budget.mjs"),
        "budget.mjs, added, 14 added, 0 removed, Claude Code: Waiting since 14:29, uses dates.mjs, store.mjs, used by add.mjs",
      );
      assert.match(find("csv.mjs"), /Codex, Claude Code: Waiting since 14:30/);
      assert.match(find("package.json"), /if allowed/);
      assert.ok(said.some((text) => text.endsWith("52 of 52 tests passed at 14:24")));
      const drawn = canvas(page).locator(".map-world");
      assert.equal(await drawn.getAttribute("aria-hidden"), "true");
    }));
});
