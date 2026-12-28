// The preview of an undo (docs/desktop.md section 12.8, docs/extension.md section 13.5): nothing is
// changed before its button, and nothing is undone twice.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { at } from "../drafts.ts";
import { LISTED } from "./table.ts";
import { button, coded, dialog, openSet, PRESS_MS, windows } from "./window.mjs";

const inWindow = windows();
const APPLY = "revert.apply";
const open = async (view, target = LISTED) => {
  await view.pro("openDialog", { kind: "undo", target });
  await dialog(view.page).waitFor();
};
const go = (page, count = 2) =>
  button(dialog(page), count === 1 ? "Undo 1 file" : `Undo ${count} files`);
const done = { result: { revert: "r", files: ["a", "b"], session: 1, episode: 1 } };
/** One file of a preview. */
const one = (path, more = {}) => ({
  ...{ path, tree: "", action: "restore", why: coded(""), conflict: null },
  ...{ current: { sha256: "1", text: "new" }, result: { text: "old" } },
  ...more,
});
const preview = (more = {}) => ({
  result: {
    ...{ id: "p1", digest: "d1", target: LISTED, title: coded("x"), ok: true, refusal: null },
    ...{ pause: null, files: [one("a.mjs")], also: [], ways: [] },
    ...more,
  },
});
const nothing = preview({
  ...{ digest: "d0", ok: false, files: [], refusal: coded("This was undone already.") },
});
const checks = async (page) =>
  await dialog(page).locator(".ui-checks li > span:nth-of-type(2)").allInnerTexts();

describe("the preview of an undo", { concurrency: 4 }, () => {
  test("comes first: it says what is written back, and nothing is changed", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:json");
      await button(page, "Undo all…").click();
      await go(page).waitFor();
      const [asked] = (await view.calls("revert.preview")).slice(-1);
      assert.deepEqual(asked.target, LISTED);
      const rows = dialog(page).getByRole("row");
      assert.match(await rows.filter({ hasText: "src/commands/list.mjs" }).innerText(), /\+2 −2/);
      assert.match(await rows.filter({ hasText: "test/list.test.mjs" }).innerText(), /−5/);
      assert.deepEqual(await checks(page), [
        ...["No later change touches these lines", "Files are still as they were"],
      ]);
      assert.match(await dialog(page).locator("footer").innerText(), /Add --json to list, 10:24/);
      await button(dialog(page), "Cancel").click();
      await dialog(page).waitFor({ state: "detached" });
      assert.deepEqual(await view.calls(APPLY), []);
    }));

  test("shows the lines of the file that is chosen, also with the keys", () =>
    inWindow({}, async (view, page) => {
      await open(view);
      const box = dialog(page).getByRole("group", { name: "src/commands/list.mjs" });
      await box.waitFor();
      const second = button(dialog(page), "test/list.test.mjs");
      await second.focus();
      await page.keyboard.press("Enter");
      await dialog(page).getByRole("group", { name: "test/list.test.mjs" }).waitFor();
      assert.equal(await second.getAttribute("aria-pressed"), "true");
    }));

  test("of one file has the scope of its lines", () =>
    inWindow({}, async (view, page) => {
      await openSet(view, "step:budget");
      await button(page, "Undo src/budget.mjs").click();
      await go(page, 1).waitFor();
      assert.deepEqual((await view.calls("revert.preview")).at(-1).target, {
        ...{ kind: "file", scope: { task: "step:budget", since: at(0) } },
        ...{ path: "src/budget.mjs", tree: "" },
      });
      assert.match(await dialog(page).getByRole("table").innerText(), /Is deleted/);
    }));

  test("two presses undo once, and the dialog goes when it is done", () =>
    inWindow({ answers: { [APPLY]: done } }, async (view, page) => {
      await open(view);
      await go(page).waitFor();
      await view.answer("revert.preview", nothing);
      await go(page).dblclick();
      await dialog(page).waitFor({ state: "detached" });
      const calls = await view.calls(APPLY);
      assert.equal(calls.length, 1);
      const { change, ...params } = calls[0];
      assert.match(change, /^[0-9a-f-]{36}$/);
      assert.deepEqual(params, {
        ...{ workspace: "w-expense-cli", preview: "undo-1", digest: "d-1", retire: [] },
      });
      await page.locator("[aria-live=polite]", { hasText: "2 files undone" }).waitFor();
    }));

  test("an answer that was lost is asked for again as the same change", () =>
    inWindow(
      { answers: { [APPLY]: { error: { kind: "internal", message: "The connection broke." } } } },
      async (view, page) => {
        await open(view);
        await go(page).click();
        await dialog(page).getByRole("alert").getByText("The connection broke.").waitFor();
        // The preview was made again meanwhile, under another name.
        await view.answer("revert.preview", preview({ id: "p2" }));
        await page.waitForTimeout(PRESS_MS);
        await go(page).click();
        await page.waitForFunction(
          () => window.harness.log.filter(({ method }) => method === "revert.apply").length === 2,
        );
        const [first, second] = await view.calls(APPLY);
        assert.deepEqual(second, first);
      },
    ));

  test("one that is no longer true is made again and says so", () =>
    inWindow({}, async (view, page) => {
      await open(view);
      await go(page).waitFor();
      const stale = "Files changed since the preview: a.mjs. Preview again.";
      await view.answer(APPLY, { error: { kind: "stale", message: stale } });
      await view.answer("revert.preview", preview({ id: "p2", digest: "d2" }));
      await go(page).click();
      await dialog(page).getByText("The files changed. This is a new preview.").waitFor();
      assert.ok(!(await checks(page)).includes("Files are still as they were"));
      await view.answer(APPLY, done);
      await page.waitForTimeout(PRESS_MS);
      await go(page, 1).click();
      await page.waitForFunction(
        () => window.harness.log.filter(({ method }) => method === "revert.apply").length === 2,
      );
      const [first, second] = await view.calls(APPLY);
      assert.deepEqual([second.preview, second.digest], ["p2", "d2"]);
      assert.notEqual(second.change, first.change);
    }));

  test("a later change on the same lines: both sides, who made it, and the ways on", () => {
    const conflict = {
      reason: coded("Codex changed these lines at 14:31."),
      left: { label: coded("#14 left, 14:09"), lines: ["one", "two"], start: 3 },
      right: {
        label: coded("Now, Codex's change at 14:31"),
        lines: ["1"],
        start: 3,
        actor: "codex",
      },
    };
    const way = { kind: "hunks", scope: LISTED.scope, path: "a.mjs", tree: "" };
    return inWindow(
      {
        answers: {
          "revert.preview": preview({
            ok: false,
            refusal: coded("Refused: Codex changed the same lines later."),
            files: [one("a.mjs", { action: "refused", why: coded("Codex, 14:31"), conflict })],
            ways: [
              {
                target: way,
                label: coded("Only the other lines"),
                effect: coded("Leaves line 3."),
              },
              { target: null, label: coded("Preview again"), effect: coded("Reads the files.") },
            ],
          }),
        },
      },
      async (view, page) => {
        await open(view);
        await dialog(page).getByText("Codex changed these lines at 14:31.").waitFor();
        const text = await dialog(page).innerText();
        for (const part of ["#14 left, 14:09", "Now, Codex's change at 14:31", "Other ways"])
          assert.ok(text.includes(part), part);
        assert.equal(await dialog(page).getByRole("img", { name: "Codex" }).count(), 1);
        assert.equal(await dialog(page).getByRole("button", { name: /^Undo/ }).count(), 0);
        const before = (await view.calls("revert.preview")).length;
        await button(dialog(page), "Preview again").click();
        await page.waitForFunction(
          (before) =>
            window.harness.log.filter(({ method }) => method === "revert.preview").length > before,
          before,
        );
        await view.answer("revert.preview", preview());
        await button(dialog(page), "Only the other lines").click();
        await go(page, 1).waitFor();
        assert.deepEqual((await view.calls("revert.preview")).at(-1).target, way);
      },
    );
  });

  test("assumptions are retired as their boxes say", () =>
    inWindow(
      {
        answers: {
          [APPLY]: done,
          "revert.preview": preview({
            also: [
              { kind: "retire", decision: 3, text: coded("Retires: skips rows"), checked: true },
              { kind: "retire", decision: 4, text: coded("Retires: the `1st`"), checked: true },
              { kind: "note", text: coded("The commit stays.") },
            ],
            staged: ["a.mjs", "b.mjs", "c.mjs", "d.mjs"],
            pause: { session: 1, sessions: [1, 2] },
          }),
        },
      },
      async (view, page) => {
        await open(view);
        // The marks of an agent's words are drawn: the name of the box is without them.
        const box = dialog(page).getByRole("checkbox", { name: "Retires: the 1st", exact: true });
        await box.uncheck();
        const said = await checks(page);
        assert.ok(said.includes("The commit stays."));
        assert.ok(said.includes("Stays staged in git: a.mjs, b.mjs, c.mjs and 1 more"));
        assert.ok(said.some((text) => text.startsWith("2 agents still work on these files.")));
        await go(page, 1).click();
        await page.waitForFunction(() =>
          window.harness.log.some(({ method }) => method === "revert.apply"),
        );
        assert.deepEqual((await view.calls(APPLY))[0].retire, [3]);
      },
    ));

  test("files that could not be written are named", () =>
    inWindow({ answers: { [APPLY]: done } }, async (view, page) => {
      await open(view);
      await go(page).waitFor();
      await view.answer("revert.preview", preview({ id: "p2", digest: "d2" }));
      await go(page).click();
      await dialog(page).getByText("Left as they were: a.mjs").waitFor();
      assert.equal(await dialog(page).getByRole("button", { name: /^Undo/ }).count(), 0);
      await button(dialog(page).locator("footer"), "Close").click();
      await dialog(page).waitFor({ state: "detached" });
    }));

  test("nothing left to undo is said, without a button", () =>
    inWindow({ answers: { "revert.preview": nothing } }, async (view, page) => {
      await open(view);
      await dialog(page).getByText("This was undone already.").waitFor();
      assert.equal(await dialog(page).getByRole("button", { name: /^Undo/ }).count(), 0);
    }));

  test("while the host is away the button is off, and after it the preview is made again", () =>
    inWindow({}, async (view, page) => {
      await open(view);
      await go(page).waitFor();
      const before = (await view.calls("revert.preview")).length;
      await view.send({ type: "host", host: { state: "starting" } });
      await page.waitForFunction(
        () => document.querySelector(".ui-dialog .ui-button-main").disabled,
      );
      await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
      await page.waitForFunction(
        () => !document.querySelector(".ui-dialog .ui-button-main").disabled,
      );
      assert.equal((await view.calls("revert.preview")).length, before + 1);
    }));

  test("a refused preview says why and is asked for again", () =>
    inWindow(
      { answers: { "revert.preview": { error: { message: "The folder is gone." } } } },
      async (view, page) => {
        await open(view);
        await dialog(page).getByText("The folder is gone.").waitFor();
        await view.answer("revert.preview", preview());
        await button(dialog(page), "Try again").click();
        await go(page, 1).waitFor();
      },
    ));
});
