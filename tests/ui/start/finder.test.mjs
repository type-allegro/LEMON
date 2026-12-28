// The finder as a person uses it (docs/desktop.md section 12.6).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { listTask } from "./table.ts";
import { answerOf, askedFor, CSV, PROJECT, proOf, until, windows } from "./window.mjs";

const inWindow = windows();
const field = (page) => page.getByRole("combobox");
const rows = (page) => page.getByRole("option");
const chosen = (page) => page.locator("[role=option][aria-selected=true]");
const group = (page, name) => page.getByRole("group", { name, exact: true });
const names = async (page, of) =>
  (await group(page, of).getByRole("option").allInnerTexts()).map((text) =>
    text.replaceAll(/\s+/g, " ").trim(),
  );
const find = async (page, text) => {
  await page.keyboard.press("Control+k");
  await field(page).fill(text);
  // The list of the word, not the one before it.
  if (text) await page.locator(".start-find mark, .start-find-none:not(:empty)").first().waitFor();
};

describe("the finder", { concurrency: 4 }, () => {
  test("shows files, functions, tasks and commands with the letters that match", () =>
    inWindow({}, async (view, page) => {
      await find(page, "store");
      await group(page, "Functions").waitFor();
      assert.deepEqual(await names(page, "Files"), [
        "store.mjs src/io Enter",
        "store.test.mjs test",
      ]);
      assert.equal((await names(page, "Functions"))[0], "readMonth() store.mjs");
      assert.match(
        (await names(page, "Tasks"))[0],
        /^Speed up report .* store\.mjs changed 14:22$/,
      );
      assert.deepEqual(await names(page, "Commands"), [
        "Show reach of store.mjs",
        "Give a task on store.mjs",
      ]);
      const marked = await page.locator(".start-find mark").allInnerTexts();
      assert.ok(marked.length > 6 && marked.every((text) => text === "store"));
      await page.getByRole("dialog", { name: "Find files, tasks, commands" }).waitFor();
      const heads = page.locator(".start-find h3");
      assert.deepEqual(await heads.allInnerTexts(), ["Files", "Functions", "Tasks", "Commands"]);
    }));

  test("chooses with the arrows, in a circle, and does it with Enter", () =>
    inWindow({}, async (view, page) => {
      await find(page, "store");
      await group(page, "Functions").waitFor();
      const count = await rows(page).count();
      const nameOf = () => field(page).getAttribute("aria-activedescendant");
      assert.equal(await chosen(page).getAttribute("id"), await nameOf());
      await page.keyboard.press("ArrowUp");
      assert.equal(
        await rows(page)
          .nth(count - 1)
          .getAttribute("aria-selected"),
        "true",
      );
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      assert.match(await chosen(page).innerText(), /store\.test\.mjs/);
      assert.equal(await chosen(page).getAttribute("id"), await nameOf());
      await page.keyboard.press("Enter");
      await field(page).waitFor({ state: "detached" });
      await until(view, "selected", (one) => one?.path === "test/store.test.mjs");
      assert.equal(await proOf(view, "side"), "properties");
    }));

  test("goes to a task, and does the command of a file", () =>
    inWindow({}, async (view, page) => {
      await find(page, "speed up");
      await group(page, "Tasks").getByRole("option").first().click();
      await until(view, "selected", (one) => one?.kind === "task");
      await find(page, "reach store");
      assert.match(await chosen(page).innerText(), /Show reach of store\.mjs/);
      await page.keyboard.press("Enter");
      await until(view, "layers", (on) => on.includes("reach"));
      await find(page, "store history");
      assert.match(await chosen(page).innerText(), /history/i);
      await page.keyboard.press("Enter");
      await until(view, "history", (one) => one !== null);
    }));

  test("has a command only while it is offered", () =>
    inWindow({ address: "pro:two" }, async (view, page) => {
      await view.openRequest(`${CSV.run}:${CSV.path}`);
      await find(page, "compare");
      await group(page, "Commands").waitFor();
      assert.deepEqual(await names(page, "Commands"), ["Compare the two versions Enter"]);
      await page.keyboard.press("Enter");
      await page.locator(".start-compare").waitFor();
      await page.evaluate(() => {
        const { state } = window.harness.sample;
        const requests = state.requests.filter(({ detail }) => detail.kind !== "conflict");
        const seq = state.seq + 1;
        window.harness.sample.state = { ...state, requests, seq };
        window.harness.send({ type: "news", seq });
      });
      await page.waitForFunction(
        () => !document.body.innerText.includes("What should 03/04/2026 give?"),
      );
      await find(page, "compare the two");
      assert.equal(await group(page, "Commands").count(), 0);
    }));

  test("shows what was used last without a word", () =>
    inWindow({}, async (view, page) => {
      await find(page, "money");
      await page.keyboard.press("Enter");
      await field(page).waitFor({ state: "detached" });
      await page.keyboard.press("Control+k");
      await group(page, "Files").waitFor();
      assert.match((await names(page, "Files"))[0], /^money\.mjs/);
      assert.ok((await names(page, "Tasks")).length > 0);
      assert.deepEqual((await names(page, "Commands")).slice(0, 1), ["New task Ctrl N"]);
    }));

  test("keeps the newer answer when an older one comes late", () =>
    inWindow({}, async (view, page) => {
      await page.evaluate(() => {
        const host = window.madeHost;
        window.late = [];
        window.madeHost = async (method, params) => {
          if (method === "flow.find" && params.query === "sto")
            await new Promise((resolve) => window.late.push(resolve));
          return host(method, params);
        };
      });
      await page.keyboard.press("Control+k");
      await field(page).fill("sto");
      await askedFor(view, "flow.find", 1);
      await field(page).fill("money");
      await group(page, "Functions").waitFor();
      const before = await names(page, "Functions");
      await page.evaluate(() => window.late.forEach((resolve) => resolve()));
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 60)));
      assert.deepEqual(await names(page, "Functions"), before);
      assert.ok(before.every((text) => /money/i.test(text)));
    }));

  test("says that nothing was found, and closes with Escape", () =>
    inWindow({}, async (view, page) => {
      await find(page, "zzzz");
      await page.getByRole("status").filter({ hasText: "Nothing found" }).waitFor();
      assert.equal(await field(page).getAttribute("aria-expanded"), "false");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Escape");
      await field(page).waitFor({ state: "detached" });
    }));

  test("shows the project as it was at an earlier time", () =>
    inWindow({ address: "pro:work" }, async (view, page) => {
      const title = /Group/;
      await find(page, "group");
      await group(page, "Tasks").getByRole("option").filter({ hasText: title }).waitFor();
      assert.ok(listTask());
      await page.keyboard.press("Escape");
      const began = await page.evaluate(
        () => window.harness.sample.state.calls.find(({ run }) => run === "run-list").called,
      );
      await view.pro("showAt", began - 60_000);
      await find(page, "group");
      assert.equal(
        await group(page, "Tasks").getByRole("option").filter({ hasText: title }).count(),
        0,
      );
    }));
});

const LARGE = {
  ...answerOf("pro:task", "flow.graph", { workspace: PROJECT }),
  others: Array.from({ length: 10_000 }, (_, i) => `src/part${i % 97}/file${i}.ts`),
};
test("answers a key at once with 10,000 files", { timeout: 60_000 }, () =>
  inWindow({ answers: { "flow.graph": { result: LARGE } } }, async (view, page) => {
    await page.keyboard.press("Control+k");
    await field(page).fill("file9999");
    await group(page, "Files").getByRole("option").filter({ hasText: "file9999.ts" }).waitFor();
    const took = await page.evaluate(async () => {
      const input = document.querySelector("[role=combobox]");
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      const typed = async (text) => {
        const from = performance.now();
        set.call(input, text);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const last = text.split(" ").at(-1);
        const isThere = () =>
          [...document.querySelectorAll(".start-find mark")].some(
            (mark) => mark.textContent.toLowerCase() === last,
          );
        while (!isThere()) {
          if (performance.now() - from > 5_000) throw new Error(`Nothing for ${text}`);
          await new Promise((resolve) => setTimeout(resolve));
        }
        return Math.round(performance.now() - from);
      };
      // Other tests run beside this one. A burst of theirs is over soon, a slow finder is not: the
      // quickest of some rounds is the finder's own time.
      const best = [];
      for (let n = 1; n <= 3 || (n <= 9 && Math.max(...best) >= 100); n++)
        for (const [i, text] of [
          ...["f", "fi", `file${n}`, `file${n}2`, `part${n} file`, `file77${n}`],
        ].entries())
          best[i] = Math.min(best[i] ?? Infinity, await typed(text));
      return best;
    });
    console.log(`ms from the key to the list: ${took.join(", ")}`);
    assert.ok(Math.max(...took) < 100, `${took}`);
  }),
);
