// The preview of a result that goes into the project's folder (docs/desktop.md sections 12.8 and
// 12.10): what it says, when its button is off, and that it is applied once.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { askedFor, callsAgain, checkedAgain, proOf } from "../start/window.mjs";
import { addressOf, sampleOf } from "../sample.ts";
import { button, coded, dialog, PRESS_MS, windows } from "./window.mjs";

const inWindow = windows();
const APPROVE = "coderun.approve";
const open = async (view) => {
  await view.pro("openDialog", { kind: "apply", run: "run-csv" });
  await dialog(view.page).waitFor();
};
const go = (page) => button(dialog(page), "Apply 3 files");
/** The request says something else than the sample. */
const having = (more) => ({
  address: "pro:apply",
  change: (sample) => {
    for (const request of sample.state.requests)
      if (request.detail.kind === "apply") Object.assign(request.detail, more);
  },
});
const rows = async (page) => {
  const all = await dialog(page).locator(".ui-checks li").allInnerTexts();
  return all.map((text) => text.split(/\s*\n\s*/));
};
const applied = { result: { run: {}, files: ["a"], episode: 1 } };

describe("the preview of a result", { concurrency: 4 }, () => {
  test("has the copy, the folder, the files with their reasons and what was checked", () =>
    inWindow({ address: "pro:apply" }, async (view, page) => {
      await open(view);
      await go(page).waitFor();
      const text = (await dialog(page).innerText()).replace(/\s+/g, " ");
      for (const part of [
        "Apply to main",
        "Codex, in the copy csv-codex",
        "your folder expense-cli",
      ])
        assert.ok(text.includes(part), part);
      assert.match(text, /src\/io\/csv\.mjs Reads the day first/);
      assert.deepEqual(await rows(page), [
        ["Passed", "53 checks passed on the merged result", "14:33"],
        ["Passed", "main has not changed since the copy was made", "14:33"],
        ["Passed", "No other task touches these files", "14:33"],
      ]);
      assert.match(text, /Can be undone afterwards/);
      assert.deepEqual(await view.calls(APPROVE), []);
    }));

  test("a reason shows its code as code, not with its marks", () =>
    inWindow({ address: "pro:apply" }, async (view, page) => {
      const { state } = sampleOf(addressOf("pro:apply"), "en");
      const requests = state.requests.map((request) => {
        if (request.id !== "run-csv") return request;
        const [first, ...files] = request.detail.files;
        const reason = "Reads the day first and runs `npm test`. Then more";
        return {
          ...request,
          detail: { ...request.detail, files: [{ ...first, reason }, ...files] },
        };
      });
      await view.put({ ...state, seq: state.seq + 1, requests });
      await open(view);
      await go(page).waitFor();
      const why = dialog(page).locator(".apply-files td:nth-child(2)").first();
      assert.equal(await why.innerText(), "Reads the day first and runs npm test");
      assert.equal(await why.locator("code").innerText(), "npm test");
    }));

  test("two presses apply once, with the digest of the preview", () =>
    inWindow({ address: "pro:apply", answers: { [APPROVE]: applied } }, async (view, page) => {
      await open(view);
      await go(page).dblclick();
      await dialog(page).waitFor({ state: "detached" });
      const calls = await view.calls(APPROVE);
      assert.equal(calls.length, 1);
      assert.deepEqual([calls[0].run, calls[0].digest], ["run-csv", "d-1"]);
      // The card of the same request does not send it again.
      await page.waitForTimeout(PRESS_MS);
      await open(view);
      assert.equal(await go(page).isEnabled(), false);
    }));

  test("an answer that was lost goes out again as the same command", () =>
    inWindow(
      {
        address: "pro:apply",
        answers: { [APPROVE]: { error: { kind: "internal", message: "The connection broke." } } },
      },
      async (view, page) => {
        await open(view);
        await go(page).click();
        await dialog(page).getByRole("alert").getByText("The connection broke.").waitFor();
        await page.waitForTimeout(PRESS_MS);
        await go(page).click();
        await page.waitForFunction(
          () =>
            window.harness.log.filter(({ method }) => method === "coderun.approve").length === 2,
        );
        const [first, second] = await view.calls(APPROVE);
        assert.deepEqual(second, first);
      },
    ));

  test("is off with the reason when the folder changed, and is checked again", () =>
    inWindow(
      having({ changed: true, blocked: coded("main changed since the copy was made.") }),
      async (view, page) => {
        await view.answer("coderun.recheck", { result: {} });
        await open(view);
        await dialog(page).getByText("main changed since the copy was made.").waitFor();
        assert.equal(await go(page).isEnabled(), false);
        for (let time = 1; time <= 2; time++) {
          await button(dialog(page), "Check again").click();
          await page.waitForFunction(
            (time) =>
              window.harness.log.filter(({ method }) => method === "coderun.recheck").length ===
              time,
            time,
          );
          await page.waitForTimeout(PRESS_MS);
        }
        const [first, second] = await view.calls("coderun.recheck");
        assert.notEqual(first.command, second.command);
      },
    ));

  const AGAIN = "run-csv-2";
  /** The result is checked again. `stand` says how the newer Run stands, and whether it asks. */
  const again = (run) =>
    inWindow(
      having({ changed: true, blocked: coded("main changed since the copy was made.") }),
      async (view, page) => {
        const { requests, calls } = await page.evaluate(() => window.harness.sample.state);
        const others = requests.filter(({ detail }) => detail.kind !== "apply");
        const asked = requests.find(({ detail }) => detail.kind === "apply");
        const detail = { ...asked.detail, run: AGAIN, changed: false, blocked: null };
        const stand = async (change, ...open) => {
          await view.answer("coderun.list", {
            result: checkedAgain("run-csv", change, "pro:apply"),
          });
          await view.put({ requests: [...others, ...open], calls: callsAgain(calls, "run-csv") });
        };
        await view.answer("coderun.recheck", { result: {} });
        await view.answer(APPROVE, applied);
        await open(view);
        await button(dialog(page), "Check again").click();
        await askedFor(view, "coderun.recheck");
        await stand({ state: "verifying", verification: null });
        await dialog(page).getByText("Checking the result on the folder as it is now…").waitFor();
        await run({ view, page, stand, next: { ...asked, id: AGAIN, detail } });
      },
    );

  test("goes on with the newer copy when it is checked again, and applies that", () =>
    again(async ({ view, page, stand, next }) => {
      const box = dialog(page);
      assert.ok((await box.innerText()).startsWith("Apply to main"));
      assert.deepEqual(await box.locator("footer").getByRole("button").allInnerTexts(), ["Close"]);
      assert.ok(await box.evaluate((one) => one.contains(document.activeElement)));
      await stand({ state: "verified" }, next);
      await go(page).waitFor();
      assert.match(await box.innerText(), /in the copy\s+csv-codex-2/);
      assert.ok(await box.evaluate((one) => one.contains(document.activeElement)));
      await page.waitForTimeout(PRESS_MS);
      await go(page).click();
      await box.waitFor({ state: "detached" });
      assert.deepEqual(
        (await view.calls(APPROVE)).map(({ run }) => run),
        [AGAIN],
      );
    }));

  test("says what failed when it was checked again, and shows the work", () =>
    again(async ({ view, page, stand }) => {
      const output = "✖ reads the day first\n1 failing";
      const failed = { command: "npm test", exitCode: 1, passed: false, output, at: 0 };
      await stand({ state: "blocked", block: "verifyFailed", verification: failed });
      await dialog(page).getByText("The checks of the result failed").waitFor();
      await dialog(page).getByText("1 failing").waitFor();
      await button(dialog(page), "Show the work").click();
      await dialog(page).waitFor({ state: "detached" });
      const { kind, key } = await proOf(view, "selected");
      assert.deepEqual([kind, await proOf(view, "side")], ["task", "properties"]);
      assert.ok(key);
      await page.locator(".start-state").getByText("The checks of the result failed").waitFor();
      await button(page, "Try again").waitFor();
    }));

  test("says who repairs it when it did not pass, and leads to what that agent asks", () =>
    again(async ({ view, page, stand }) => {
      const session = 900;
      const { calls } = await page.evaluate(() => window.harness.sample.state);
      const [{ agents }] = checkedAgain("run-csv", {}, "pro:apply").runs;
      const working = agents.map((agent) => ({ ...agent, session }));
      await stand({ state: "running", agents: working });
      await dialog(page).getByText("Codex is repairing it.").waitFor();
      await button(dialog(page), "Show the work").waitFor();

      const call = calls.find(({ run }) => run === "run-csv");
      const { requests } = sampleOf(addressOf("pro:ask"), "en").state;
      const tool = requests.find(({ detail }) => detail.kind === "tool");
      const own = { ...call, id: "codex/repair", session, run: AGAIN };
      await view.put({
        calls: [own, ...callsAgain(calls, "run-csv")],
        requests: [{ ...tool, id: "ask-repair", call: own.id }],
      });
      await dialog(page).getByText("Waits for your answer").waitFor();
      await button(dialog(page), "Show the request").click();
      await dialog(page).waitFor({ state: "detached" });
      assert.equal(await proOf(view, "side"), "requests");
    }));

  test("waits for the request of a result that has just passed", () =>
    again(async ({ page, stand, next }) => {
      await stand({ state: "verified" });
      await page.waitForTimeout(300);
      const said = await dialog(page).innerText();
      assert.match(said, /Checking the result on the folder as it is now…/);
      assert.doesNotMatch(said, /no longer waits/);
      await stand({ state: "verified" }, next);
      await go(page).waitFor();
    }));

  test("is off while the person has other changes at a path of the result", () =>
    inWindow(
      {
        address: "pro:apply",
        answers: {
          "coderun.preview": { result: { files: [], digest: "d-1", changed: ["src/io/csv.mjs"] } },
        },
      },
      async (view, page) => {
        await open(view);
        await dialog(page).getByText("src/io/csv.mjs has other changes").waitFor();
        assert.equal(await go(page).isEnabled(), false);
        await view.answer("coderun.preview", { result: { files: [], digest: "d-2" } });
        await button(dialog(page), "Check again").click();
        await go(page).click();
        assert.equal((await view.calls(APPROVE)).at(-1).digest, "d-2");
      },
    ));

  test("names the files other work touches, and may still be applied", () =>
    inWindow(having({ shared: ["src/io/csv.mjs", "src/core/dates.mjs"] }), async (view, page) => {
      await open(view);
      await dialog(page).getByText("Another task changed src/io/csv.mjs and 1 more too").waitFor();
      assert.equal(await go(page).isEnabled(), true);
    }));

  test("without a command for checks it says that nothing was checked", () =>
    inWindow(having({ checks: null }), async (view, page) => {
      await open(view);
      await dialog(page)
        .getByText("Nothing was checked: no command for checks was found")
        .waitFor();
      await go(page).waitFor();
      assert.equal(await go(page).isEnabled(), true);
    }));

  test("a result that no longer waits says so", () =>
    inWindow({ address: "pro:apply" }, async (view, page) => {
      await open(view);
      await go(page).waitFor();
      await view.put({ requests: [] });
      await dialog(page).getByText("This no longer waits to be applied").waitFor();
      await button(dialog(page).locator("footer"), "Close").click();
      await dialog(page).waitFor({ state: "detached" });
    }));

  test("while the host is away nothing can be applied", () =>
    inWindow({ address: "pro:apply" }, async (view, page) => {
      await open(view);
      await go(page).waitFor();
      await view.send({ type: "host", host: { state: "starting" } });
      await page.waitForFunction(
        () => document.querySelector(".ui-dialog .ui-button-answer").disabled,
      );
    }));
});
