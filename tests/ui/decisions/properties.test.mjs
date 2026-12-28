// The chosen decision (docs/desktop.md section 12.9): only `Right` and the person's own words make an
// assumption the person's, once, and nothing else does.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { decision, MANY, PROJECT, told } from "./states.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const TAKEN = { "journal.decide": { result: { decision: null } } };
const ONE = decision(1, { value: "Empty lines are skipped." });

const withDecision = async (id, answers, run) => {
  const view = await harness.open({ address: "pro:ask", answers: { ...TAKEN, ...answers } });
  try {
    await view.pro("selectDecision", id);
    const side = view.page.locator(".decisions-properties");
    await side.getByRole("heading").first().waitFor();
    await run(side, view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const button = (side, name) => side.getByRole("button", { name, exact: true });
/** What was sent, without the change each decision has. */
const decided = async (view) =>
  (await view.calls("journal.decide")).map(({ change, ...params }) => {
    assert.match(change, /^[0-9a-f-]{36}$/);
    return params;
  });

describe("the properties of a decision", { concurrency: 4 }, () => {
  test("say who assumed it, when, why, and where it is used", () =>
    withDecision(4, {}, async (side, _, page) => {
      await side.getByText("Claude Code assumed this at 14:21").waitFor();
      await side.getByText("Your instruction named no start day.").waitFor();
      await side.getByRole("button", { name: /Add monthly budget limits$/ }).waitFor();
      await button(side, "src/budget.mjs").click();
      await side.waitFor({ state: "detached" });
      assert.equal(await page.getByRole("tab", { name: "Properties" }).count(), 1);
    }));

  test("a click on the task selects it", () =>
    withDecision(4, {}, async (side) => {
      await side.getByRole("button", { name: /Add monthly budget limits$/ }).click();
      await side.waitFor({ state: "detached" });
    }));

  test("`Right` confirms it, once however often it is pressed", () =>
    withDecision(1, told([ONE]), async (side, view) => {
      const settled = { ...ONE, status: "confirmed", confirmed: ONE.created + 60_000 };
      await view.answer("journal.decisions", told([settled])["journal.decisions"]);
      await button(side, "Right").dblclick();
      await side.getByText("Codex assumed this, you confirmed it at 11:42").waitFor();
      assert.deepEqual(await decided(view), [{ workspace: PROJECT, action: "confirm", id: 1 }]);
      assert.equal(await button(side, "Right").count(), 0);
      assert.equal(await button(side, "Change…").count(), 1);
    }));

  test("`Change…` takes the person's own words and goes on to the decision they made", () =>
    withDecision(1, told([ONE]), async (side, view, page) => {
      await button(side, "Change…").click();
      const field = side.getByRole("textbox");
      assert.equal(await field.inputValue(), ONE.value);
      // The words as they are say nothing new.
      await page.keyboard.press("Enter");
      assert.deepEqual(await decided(view), []);
      const own = decision(2, {
        ...{ status: "decided", actor: "person", session: null, supersedes: 1 },
        value: "Empty lines end the file.",
      });
      const old = { ...ONE, status: "replaced", replacedBy: 2 };
      await view.answer("journal.decisions", told([old, own])["journal.decisions"]);
      await field.fill("  Empty lines end the file. ");
      await page.keyboard.press("Enter");
      await side.getByRole("heading", { name: "Empty lines end the file", exact: true }).waitFor();
      assert.deepEqual(await decided(view), [
        { workspace: PROJECT, action: "replace", id: 1, value: "Empty lines end the file." },
      ]);
      await side.getByText("You decided this at 11:42").waitFor();
      // What it took the place of, and from there the way back.
      await button(side, "Empty lines are skipped").click();
      await side.getByRole("heading", { name: "Empty lines are skipped", exact: true }).waitFor();
      assert.equal(await side.getByRole("button", { name: /Right|Change/ }).count(), 0);
      await button(side, "Empty lines end the file").waitFor();
    }));

  test("Escape closes the field and gives the focus back; nothing is sent", () =>
    withDecision(3, told(MANY), async (side, view, page) => {
      assert.equal(await button(side, "Right").count(), 0);
      await button(side, "Change…").click();
      await side.getByRole("textbox").fill("Something else.");
      await page.keyboard.press("Escape");
      await button(side, "Change…").waitFor();
      await page.waitForFunction(() => document.activeElement.textContent === "Change…");
      await button(side, "Change…").click();
      assert.equal(await side.getByRole("textbox").inputValue(), MANY[2].value);
      assert.deepEqual(await decided(view), []);
    }));

  test("what was typed is still there after another thing was looked at", () =>
    withDecision(3, told(MANY), async (side, view) => {
      await button(side, "Change…").click();
      await side.getByRole("textbox").fill("Half a sen");
      await view.pro("selectDecision", 1);
      await side.getByRole("heading", { name: /The import/ }).waitFor();
      await view.pro("selectDecision", 3);
      assert.equal(await side.getByRole("textbox").inputValue(), "Half a sen");
    }));

  test("a refusal is shown and it can be sent again", () => {
    const no = { "journal.decide": { error: { kind: "stale", message: "It was changed since." } } };
    return withDecision(1, { ...told([ONE]), ...no }, async (side, view, page) => {
      await button(side, "Right").click();
      await side.getByRole("alert").getByText("It was changed since.").waitFor();
      await page.waitForTimeout(750);
      await button(side, "Right").click();
      await page.waitForFunction(
        () => window.harness.log.filter(({ method }) => method === "journal.decide").length === 2,
      );
      assert.equal((await decided(view)).length, 2);
    });
  });

  test("while the host is away nothing can be decided, and the decision stays", () =>
    withDecision(4, {}, async (side, view) => {
      await view.send({ type: "host", host: { state: "stopped", message: null } });
      await side.locator("button:disabled", { hasText: "Right" }).waitFor();
      await side.getByText("Your instruction named no start day.").waitFor();
    }));

  test("one that is not in the records says so", async () => {
    const view = await harness.open({ address: "pro:ask" });
    await view.pro("selectDecision", 99);
    await view.page.getByText("This decision is not recorded.").waitFor();
    await view.close();
  });
});
