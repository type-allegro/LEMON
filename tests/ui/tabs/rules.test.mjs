// The tab of the saved answers (SPEC.md 8.11, docs/desktop.md 7.9 and 12.9): when each was used, and
// that one goes, comes back or is written only once and only while the host can take it.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { time } from "../story/engine.ts";
import { goAway, lookAt, openTab, settled } from "./open.ts";
import { approval, APPROVALS, decision, listOf, PROJECT, rule } from "./scenes.ts";

const PRESS_MS = 750;
const RULES = [
  rule("rule-a", { commandPrefix: ["npm", "test"] }),
  rule("rule-b", { commandPrefix: ["git", "push"] }, { session: 1 }),
];
const DECISIONS = [
  decision(1, "Amounts are kept in cents."),
  decision(2, "Months are split by local time.", {
    ...{ status: "confirmed", actor: "codex", created: time(12), confirmed: time(20) },
  }),
  decision(3, "One file a month.", { status: "assumption", actor: "codex" }),
];
const WAITS = { risk: [{ kind: "delete", severity: "danger" }], decision: null, decidedBy: null };
const ANSWERS = {
  "approval.rules": { result: { rules: RULES } },
  "approval.list": listOf([
    approval(10, { rule: "rule-a", decidedBy: "rule" }),
    approval(25, { rule: "rule-a", decidedBy: "rule" }),
    approval(26, { rule: "rule-a" }),
    approval(14, { ...WAITS, decided: time(16) }),
    approval(35, { ...WAITS, state: "pending", decided: null }),
  ]),
  "journal.decisions": { result: { decisions: DECISIONS } },
  "approval.removeRule": { result: { rule: RULES[0] } },
  "approval.saveRule": { result: { rule: { ...RULES[0], id: "rule-c" } } },
  "journal.decide": { result: { decision: DECISIONS[0] } },
};

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const inTab = async (options, run) => {
  const view = await openTab(harness, {
    ...{ scene: "pro-rules", tab: "rules", ...options },
    answers: { ...ANSWERS, ...options.answers },
  });
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const toast = (page) => page.locator(".tl-toast");
const row = (page, name) => page.locator(".tl-rule").filter({ hasText: name });
const rows = (page) => page.locator(".tl-rule-name").allInnerTexts();
const called = (page, method, count) =>
  page.waitForFunction(
    ({ method, count }) =>
      window.harness.log.filter((one) => one.method === method).length >= count,
    { method, count },
  );
/** What the host has from now on. */
const has = async (view, { rules, decisions }) => {
  if (rules) await view.answer("approval.rules", { result: { rules } });
  if (decisions) await view.answer("journal.decisions", { result: { decisions } });
};
const write = async (page, text) => {
  if ((await page.locator(".tl-field").count()) === 0) await button(page, "Add").click();
  await page.locator(".tl-field").fill(text);
  await page.locator(".tl-field").press("Enter");
};

describe("what is drawn", { concurrency: 4 }, () => {
  test("the rules that last, with a bar for each request they answered", () =>
    inTab({}, async (view, page) => {
      const names = (await rows(page)).join("\n");
      assert.ok(names.includes("npm test"));
      // That of one conversation ends with it.
      assert.ok(!names.includes("git push"));
      assert.equal(await row(page, "npm test").locator(".tl-pass").count(), 2);
      assert.ok((await row(page, "npm test").innerText()).includes("2x"));
    }));

  test("a rule for all projects says so, and one of the project does not", () =>
    inTab(
      {
        answers: {
          "approval.rules": {
            result: {
              rules: [
                RULES[0],
                rule("rule-e", { commandPrefix: ["npm", "run", "lint"] }, { workspace: "*" }),
              ],
            },
          },
        },
      },
      async (_view, page) => {
        assert.match(await row(page, "npm run lint").innerText(), /command, in all projects/);
        assert.doesNotMatch(await row(page, "npm test").innerText(), /all projects/);
      },
    ));

  test("what always asks, with its waits, a lock and no way to remove it", () =>
    inTab({}, async (view, page) => {
      const danger = row(page, "Commands that cannot be undone");
      assert.equal(await danger.locator(".tl-asked").count(), 2);
      assert.equal(await danger.locator(".tl-asked-over").count(), 1);
      const apply = row(page, "Apply to main");
      assert.ok((await apply.innerText()).includes("None yet"));
      for (const one of [danger, apply]) {
        assert.equal(await one.getByRole("button").count(), 0);
        assert.equal(
          await one.getByRole("img", { name: "Always asks, cannot be removed" }).count(),
          1,
        );
      }
    }));

  test("an application that waits is a wait of today", () =>
    inTab({ scene: "pro-apply" }, async (view, page) => {
      const apply = row(page, "Apply to main");
      assert.equal(await apply.locator(".tl-asked:not(.tl-asked-over)").count(), 1);
      assert.ok((await apply.innerText()).includes("1x"));
    }));

  test("the decisions that hold, each with its source, and no assumption", () =>
    inTab({}, async (view, page) => {
      const names = (await rows(page)).join("\n");
      assert.ok(!names.includes("One file a month"));
      const [own, confirmed] = [row(page, "Amounts are kept"), row(page, "Months are split")];
      assert.ok((await own.innerText()).includes("You"));
      assert.equal(await own.locator(".tl-kept").count(), 1);
      assert.equal(await confirmed.locator(".tl-kept").count(), 2);
      assert.ok(!(await confirmed.innerText()).includes("You"));
    }));

  test("the scale begins with the first event of the day and has the line of now", () =>
    inTab({ answers: { "approval.list": listOf(APPROVALS) } }, async (view, page) => {
      const line = await page.locator(".tl-rules-now").boundingBox();
      const ticks = await page
        .locator(".tl-rules .tl-ruler span")
        .evaluateAll((all) =>
          all.map((one) => [one.textContent, one.getBoundingClientRect().x + one.offsetWidth / 2]),
        );
      assert.ok(ticks.length > 1);
      const isLater = ([text]) => text > "14:31";
      for (const tick of ticks) assert.equal(tick[1] > line.x, isLater(tick), String(tick));
    }));

  test("nothing at all is said as nothing", () =>
    inTab(
      {
        answers: {
          "approval.rules": { result: { rules: [] } },
          "approval.list": listOf([]),
          "journal.decisions": { result: { decisions: [] } },
        },
      },
      async (view, page) => {
        assert.equal(await page.getByText("None yet", { exact: true }).count(), 4);
        assert.equal(await page.locator(".tl-rule button").count(), 0);
      },
    ));
});

describe("a rule", { concurrency: 4 }, () => {
  test("is removed once, and comes back as the same rule", () =>
    inTab({}, async (view, page) => {
      await has(view, { rules: [] });
      await row(page, "npm test").getByRole("button").dblclick();
      await toast(page).waitFor();
      assert.deepEqual(
        (await view.calls("approval.removeRule")).map(({ rule }) => rule),
        ["rule-a"],
      );
      await row(page, "npm test").waitFor({ state: "detached" });
      await has(view, { rules: RULES });
      await page.waitForTimeout(PRESS_MS);
      await toast(page).getByRole("button", { name: "Restore" }).click();
      await row(page, "npm test").waitFor();
      const [{ rule: saved }] = await view.calls("approval.saveRule");
      const { workspace, agent, toolName, match, session, risk } = RULES[0];
      assert.deepEqual(saved, { workspace, agent, toolName, match, session, risk });
    }));

  test("that the host keeps stays, and the reason is said", () =>
    inTab(
      { answers: { "approval.removeRule": { error: { message: "The record is locked." } } } },
      async (view, page) => {
        await row(page, "npm test").getByRole("button").click();
        await toast(page).waitFor();
        assert.ok((await toast(page).innerText()).includes("locked"));
        assert.equal(await toast(page).getByRole("button").count(), 0);
        assert.equal(await row(page, "npm test").count(), 1);
      },
    ));

  test("is not written by hand", () =>
    inTab({}, async (view, page) => {
      await write(page, "npm run build");
      await toast(page).waitFor();
      assert.equal((await view.calls("approval.saveRule")).length, 0);
    }));
});

describe("a decision", { concurrency: 4 }, () => {
  test("is added as one of the person", () =>
    inTab({}, async (view, page) => {
      await has(view, {
        decisions: [...DECISIONS, decision(4, "The list never changes its columns")],
      });
      await write(page, "  The list never changes its columns ");
      await row(page, "never changes its columns").waitFor();
      const sent = await view.calls("journal.decide");
      assert.equal(sent.length, 1);
      const [{ change, ...own }] = sent;
      assert.equal(typeof change, "string");
      const text = "The list never changes its columns";
      assert.deepEqual(own, { workspace: PROJECT, action: "create", key: text, value: text });
      assert.equal(await toast(page).innerText(), "Added");
      assert.equal(await page.locator(".tl-field").count(), 0);
    }));

  test("that is there is not added", () =>
    inTab({}, async (view, page) => {
      await write(page, "amounts are  kept in cents");
      await toast(page).waitFor();
      assert.equal(await toast(page).innerText(), "Already there");
      assert.equal((await view.calls("journal.decide")).length, 0);
    }));

  test("without words is not added, and Escape closes the field", () =>
    inTab({}, async (view, page) => {
      await write(page, "   ");
      assert.equal(await page.locator(".tl-field").count(), 1);
      await page.locator(".tl-field").press("Escape");
      assert.equal(await page.locator(".tl-field").count(), 0);
      assert.equal((await view.calls("journal.decide")).length, 0);
    }));

  test("that the host refuses keeps its words", () =>
    inTab(
      { answers: { "journal.decide": { error: { message: "Too long." } } } },
      async (view, page) => {
        await write(page, "Another one");
        await toast(page).waitFor();
        assert.equal(await page.locator(".tl-field").inputValue(), "Another one");
      },
    ));

  test("is retired, and comes back as one of the person", () =>
    inTab({}, async (view, page) => {
      await has(view, { decisions: DECISIONS.slice(0, 1) });
      await row(page, "Months are split").getByRole("button").click();
      await toast(page).waitFor();
      await row(page, "Months are split").waitFor({ state: "detached" });
      const [{ change: _, ...retired }] = await view.calls("journal.decide");
      assert.deepEqual(retired, { workspace: PROJECT, action: "retire", id: 2 });
      await page.waitForTimeout(PRESS_MS);
      await toast(page).getByRole("button", { name: "Restore" }).click();
      await called(page, "journal.decide", 2);
      const [, { action, value, id }] = await view.calls("journal.decide");
      assert.deepEqual(
        [action, value, id],
        ["create", "Months are split by local time.", undefined],
      );
    }));
});

test("an earlier moment has what was there then, and nothing can be changed", () =>
  inTab({}, async (view, page) => {
    await lookAt(view, time(18));
    assert.equal(await row(page, "npm test").locator(".tl-pass").count(), 1);
    // It waits at 35 only, and it was confirmed at 20: then it was an assumption.
    assert.equal(await page.locator(".tl-asked").count(), 1);
    assert.equal(await row(page, "Months are split").count(), 0);
    assert.equal(await page.locator(".tl-rule button").count(), 0);
    assert.equal(await button(page, "Add").count(), 0);
    await page.locator(".tl-rewound button").click();
    await button(page, "Add").waitFor();
  }));

test("while the host is away nothing is removed and nothing is added", () =>
  inTab({}, async (view, page) => {
    const names = await rows(page);
    await goAway(view);
    assert.deepEqual(await rows(page), names);
    for (const one of [...(await page.locator(".tl-rule button").all()), button(page, "Add")]) {
      assert.ok(await one.isDisabled());
      await one.click({ force: true });
    }
    await settled(view);
    for (const method of ["approval.removeRule", "journal.decide"])
      assert.equal((await view.calls(method)).length, 0);
    assert.equal(await page.locator(".tl-field").count(), 0);
  }));
