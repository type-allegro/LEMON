// What the workbench of the timeline does (docs/design/canvas-timeline/SPEC.md 8.1 and 8.7): the tabs of
// the tree and of the right column, the file on screen, the bar, the answers, and an earlier moment.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { HERE, pass, settled, withBench } from "./open.ts";
import { backTo, button, clock, tab, toNow, word } from "./words.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** The cards can be answered when they stood still for a moment (ui/cards). */
const STILL = 500;
const open = (options, run) =>
  withBench(harness, { language: "en", theme: "dark", ...options }, run);
const texts = (page, selector) => page.locator(selector).allInnerTexts();
const shown = (page) => page.locator(".tl-viewer").getAttribute("aria-label");
/** What was decided. Each decision has an ID of its own, so that it counts once. */
const sent = async (view, method) =>
  (await view.calls(method)).map(({ change, ...params }) => {
    assert.equal(typeof change, "string");
    return params;
  });
const topOf = (page) =>
  page.locator(".tl-top").evaluate((one) => one.getBoundingClientRect().height);

describe("the tree", { concurrency: 3 }, () => {
  test("has the files by folder, the features with their percentages, and the functions", () =>
    open({ scene: "pro-now" }, async (_, page) => {
      assert.ok((await texts(page, ".tl-tree-dir")).includes("src/io"));
      const store = page.locator(".tl-tf", { hasText: "store.mjs" });
      assert.match(await store.innerText(), /\+9\s*−3/);
      assert.equal(await store.locator("svg").count(), 1);
      // What nobody changed is pale and has no number.
      const money = page.locator(".tl-tf", { hasText: "money.mjs" });
      assert.match(await money.getAttribute("class"), /tl-pale/);
      assert.equal((await money.innerText()).trim(), "money.mjs");

      await tab(page, "en", "time.features").click();
      const percents = await texts(page, ".tl-tree-ft .tl-num");
      assert.deepEqual(percents, ["47%", "43%", "61%", "62%"]);

      await tab(page, "en", "time.functions").click();
      const functions = await texts(page, ".tl-tf-fn");
      assert.match(functions[0], /budgetLeft\(\)/);
      // A function leads to the flow of the code, with its file chosen when the person comes back.
      await page.locator(".tl-tf-fn", { hasText: "readMonth()" }).click();
      assert.equal(await page.locator(".tl-viewer").count(), 0);
      await button(page, "en", "time.tab.time").click();
      assert.equal(await shown(page), "src/io/store.mjs");
    }));

  test("opens a file, and the code stands in its tab", () =>
    open({ scene: "pro-now" }, async (view, page) => {
      assert.equal(await shown(page), "src/budget.mjs");
      await page.locator(".tl-tf", { hasText: "add.mjs" }).first().click();
      await settled(view);
      assert.equal(await shown(page), "src/commands/add.mjs");
      assert.equal(
        await page.locator(".tl-ptab-one.tl-ptab-on", { hasText: "add.mjs" }).count(),
        1,
      );
      assert.match(await page.locator(".tl-vsub").innerText(), /Claude, 14:27/);
      assert.match(await page.locator(".tl-vcode").innerText(), /over its limit/);
      // One that nobody changed says so and is there as a whole.
      await page.locator(".tl-tf", { hasText: "money.mjs" }).click();
      await settled(view);
      assert.match(await page.locator(".tl-vsub").innerText(), /No changes/);
      assert.equal(await button(page, "en", "time.code.whole").count(), 0);
    }));

  test("shows the lines round a change, and the whole file when asked", () =>
    open({ scene: "pro-now" }, async (view, page) => {
      await page.locator(".tl-tf", { hasText: "store.mjs" }).click();
      await settled(view);
      const lines = () => page.locator(".tl-vcode .kit-cl").count();
      const few = await lines();
      await button(page, "en", "time.code.whole").click();
      assert.ok((await lines()) > few);
      await button(page, "en", "time.code.changes").click();
      assert.equal(await lines(), few);
    }));

  test("is in a drawer over the code of a narrow window; Escape or a file closes it", () =>
    open({ scene: "pro-now", size: { width: 900, height: 700 } }, async (_, page) => {
      const tree = page.locator(".tl-tree");
      assert.equal(await tree.count(), 0);
      await button(page, "en", "time.files.list").click();
      await tree.waitFor();
      await page.keyboard.press("Escape");
      await tree.waitFor({ state: "detached" });
      await button(page, "en", "time.files.list").click();
      await page.locator(".tl-tf", { hasText: "report.mjs" }).first().click();
      await tree.waitFor({ state: "detached" });
      assert.equal(await shown(page), "bench/report.mjs");
    }));
});

describe("the right column", { concurrency: 3 }, () => {
  test("has my turn, the plan and the step that is chosen in it", () =>
    open({ scene: "pro-now" }, async (view, page) => {
      assert.equal(await tab(page, "en", "time.turn").innerText(), "Your turn 2");
      await tab(page, "en", "time.step").click();
      assert.match(await page.locator(".tl-right").innerText(), /No step selected/);
      await tab(page, "en", "time.plan").click();
      assert.equal(await page.locator(".tl-pl").count(), 15);
      await page.locator(".tl-pl").nth(1).click();
      await settled(view);
      const step = page.locator(".tl-sinfo");
      assert.match(await step.innerText(), /14:24 to 14:29/);
      assert.equal(await step.locator(".tl-cks li").count(), 3);
      await step.getByRole("button", { name: /add\.mjs/ }).click();
      assert.equal(await shown(page), "src/commands/add.mjs");
    }));

  test("a request is answered in it as its card promises", () =>
    open(
      { scene: "pro-now", answers: { "approval.decide": { result: {} } } },
      async (view, page) => {
        await pass(page, STILL);
        await page
          .locator(".tl-right .cd-card")
          .getByRole("button", { name: /^Allow once/ })
          .click();
        await settled(view);
        assert.deepEqual(await sent(view, "approval.decide"), [
          { approval: "r-dep", decision: "allow" },
        ]);
      },
    ));

  test("the request of another project is one line that leads there", () =>
    open({ scene: "pro-now" }, async (view, page) => {
      const other = page.locator(".tl-other");
      assert.match(await other.innerText(), /shop-web[^]*npm run migrate[^]*3\s*min/);
      await other.getByRole("button").click();
      const settings = (await view.acts("settings")).map(({ change }) => change.project);
      assert.deepEqual(settings.filter(Boolean), ["w-shop-web"]);
    }));

  test("what changed in the plan stands there until it was seen", () =>
    open({ scene: "pro-change" }, async (_, page) => {
      const card = page.locator(".tl-chg");
      assert.match(await card.innerText(), /^Codex changed the plan/);
      await button(page, "en", "time.changed.seen").click();
      assert.equal(await card.count(), 0);
      assert.match(await page.locator(".tl-right").innerText(), /Nothing to answer right now/);
    }));

  test("says that everything is done, with the steps and the tests", () =>
    open({ scene: "pro-end" }, async (_, page) => {
      const said = await page.locator(".tl-right").innerText();
      assert.match(said, /All steps are done/);
      assert.match(said, /16 steps, 58 tests pass/);
      // A called conversation works in the folder itself: there is nothing to apply.
      assert.equal(await page.getByRole("button", { name: /apply/i }).count(), 0);
    }));

  test("has what goes on with an ended conversation, and no command of a terminal", () =>
    open({ scene: "pro-ended" }, async (view, page) => {
      const card = page.locator(".tl-chg");
      assert.match(await card.innerText(), /Chat ended at 14:52/);
      const controls = card.locator("[data-say-controls]");
      assert.equal(await controls.getAttribute("data-say-controls"), "claude-code/t1");
      assert.match(await controls.getAttribute("class"), /\bkit-pro\b/);
      assert.equal(await card.locator("code").count(), 0);
      assert.doesNotMatch(await card.innerText(), /resume/);
      for (const one of await card.getByRole("button").all()) await one.click();
      assert.deepEqual(await view.acts("copy"), []);
    }));
});

describe("the bar", { concurrency: 3 }, () => {
  test("is dragged up and down, and a double click gives back what it was", () =>
    open({ scene: "pro-now" }, async (_, page) => {
      const first = await topOf(page);
      const { x, y } = await page.locator(".tl-tcd").boundingBox();
      const drag = async (by) => {
        const from = y + 8 + (await topOf(page)) - first;
        await page.mouse.move(x + 10, from);
        await page.mouse.down();
        await page.mouse.move(x + 10, from + by / 2);
        await page.mouse.move(x + 10, from + by);
        await page.mouse.up();
      };
      await drag(80);
      assert.equal(await topOf(page), first + 80);
      await drag(-150);
      assert.equal(await topOf(page), first - 70);
      // Neither side is dragged away.
      await drag(-600);
      assert.equal(await topOf(page), 120);
      await page.locator(".tl-tcd").dblclick();
      assert.equal(await topOf(page), first);
    }));

  test("is moved with the keys too", () =>
    open({ scene: "pro-now" }, async (_, page) => {
      const first = await topOf(page);
      const edge = page.getByRole("separator", { name: word("en", "time.bar") });
      await edge.press("ArrowDown");
      assert.equal(await topOf(page), first + 16);
      await edge.press("Shift+ArrowUp");
      assert.equal(await topOf(page), first - 48);
      await edge.press("Enter");
      assert.equal(await topOf(page), first);
    }));

  test("groups the board, and leaves the workbench for the timeline alone", () =>
    open({ scene: "pro-now" }, async (_, page) => {
      const group = page.locator(".tl-trs .tl-seg button");
      await group.nth(1).click();
      assert.deepEqual(
        await group.evaluateAll((all) => all.map((one) => one.getAttribute("aria-pressed"))),
        ["false", "true", "false"],
      );
      await button(page, "en", "time.wide").click();
      assert.equal(await page.locator(".tl-bench").count(), 0);
    }));

  test("plays from the start to now", () =>
    open({ scene: "pro-now", motion: true }, async (_, page) => {
      const now = await clock(page);
      assert.ok(await button(page, "en", "time.move.next").isDisabled());
      await button(page, "en", "time.move.play").click();
      await button(page, "en", "time.move.stop").waitFor();
      await page.waitForFunction(() =>
        /^13:5[1-9]/.test(document.querySelector(".tl-tcd").innerText),
      );
      await button(page, "en", "time.move.stop").click();
      const stood = await clock(page);
      await pass(page, 300);
      assert.equal(await clock(page), stood);
      await page.locator(".tl-trs").getByRole("button", { name: "Back to now" }).last().click();
      assert.equal(await clock(page), now);
    }));

  test("the arrow keys go to what happened before and after, and the space bar lets the line run", () =>
    open({ scene: "pro-now", motion: true }, async (_, page) => {
      const now = await clock(page);
      await page.keyboard.press("ArrowLeft");
      const earlier = await clock(page);
      assert.ok(earlier < now, earlier);
      // Several things can have happened in one minute.
      for (let i = 0; i < 6; i += 1) await page.keyboard.press("ArrowLeft");
      const far = await clock(page);
      assert.ok(far < earlier, far);
      for (let i = 0; i < 6; i += 1) await page.keyboard.press("ArrowRight");
      assert.equal(await clock(page), earlier);
      // The focus is on nothing the space bar would press.
      await page.keyboard.press("Space");
      await button(page, "en", "time.move.stop").waitFor();
      await page.keyboard.press("Space");
      await button(page, "en", "time.move.play").waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await clock(page), now);
    }));
});

describe("an earlier moment", { concurrency: 3 }, () => {
  test("shows the file and the numbers of then, and nothing can be answered", () =>
    open({ scene: "pro-rewind" }, async (view, page) => {
      await toNow(page, "en");
      await page.locator(".tl-tf", { hasText: "store.mjs" }).click();
      await settled(view);
      const now = await page.locator(".tl-vcode").innerText();
      // Both requests that wait have their card.
      assert.equal(await page.locator(".tl-right .cd-card").count(), 2);

      await backTo(page, "en", "14:19");
      await pass(page, STILL);
      await settled(view);
      assert.match(await page.locator(".tl-vsub").innerText(), /Codex at 14:19/);
      const then = await page.locator(".tl-vcode").innerText();
      assert.notEqual(then, now);
      assert.match(then, /months\.has\(key\)/);
      const { scope } = (await view.calls("changes.file")).findLast(
        ({ path }) => path === "src/io/store.mjs",
      );
      // From the plan of 13:50 up to the moment.
      assert.equal(Math.floor((scope.until - scope.since) / 60_000), 29);

      const column = page.locator(".tl-right");
      assert.match(await column.innerText(), /Rewound to 14:19[^]*26\s*%[^]*54% now/);
      assert.match(await page.locator(".tl-sbar").innerText(), /26% then, 54% now/);
      assert.equal(await page.locator(".cd-card").count(), 0);
      assert.equal(await page.getByRole("tab", { name: /Your turn/ }).count(), 0);
      await page.keyboard.press("Alt+a");
      await page.keyboard.press("Alt+d");
      assert.deepEqual(await view.calls("approval.decide"), []);

      await column.getByRole("button", { name: "Back to now" }).click();
      assert.equal(await page.locator(".tl-right .cd-card").count(), 2);
    }));

  test("goes back in the files only when asked, with what the host said it would undo", () =>
    open({ scene: "pro-rewind" }, async (view, page) => {
      await backTo(page, "en", "14:19");
      await pass(page, STILL);
      await settled(view);
      // The preview of the moment on screen: the one of a moment on the way may have been asked for before.
      const { target } = (await view.calls("revert.preview")).at(-1);
      assert.equal(target.scope.since % 60_000, 1);
      assert.deepEqual(await view.calls("revert.apply"), []);
      await button(page, "en", "time.past.go").click();
      await settled(view);
      assert.deepEqual(await sent(view, "revert.apply"), [
        { workspace: HERE, preview: "undo-1", digest: "d-1", retire: [] },
      ]);
      assert.match(await page.locator(".tl-right").innerText(), /Went back to 14:19/);
      assert.equal(await clock(page), "14:31");
    }));
});

test("while the host is away everything stays as it was and nothing can be answered", () =>
  open({ scene: "pro-offline" }, async (view, page) => {
    await pass(page, STILL);
    assert.match(await page.locator(".tl-sbar").innerText(), /No updates[^]*54%, received at/);
    const card = page.locator(".tl-right .cd-card").first();
    for (const one of await card.locator(".cd-end").getByRole("button").all())
      assert.ok(await one.evaluate((it) => it.matches(":disabled, [aria-disabled='true']")));
    assert.deepEqual(await view.calls("approval.decide"), []);
  }));

test("no button of the code or of a step hands words to an agent: a step leads to its conversation", () =>
  open({ scene: "pro-now" }, async (view, page) => {
    await page.locator(".tl-vsub").waitFor();
    assert.equal(await page.locator(".tl-vsub").getByRole("button").count(), 0);
    // A step of the plan leads to the tab `Step`.
    await tab(page, "en", "time.plan").click();
    await page.locator(".tl-pl").nth(1).click();
    const answers = page.locator(".tl-sinfo > .tl-answers").getByRole("button");
    await answers.last().waitFor();
    assert.deepEqual(await answers.allInnerTexts(), ["Open as a timeline", "Message"]);
    await answers.last().click();
    const said = page.locator(".tl-right .tl-talk [data-say]");
    assert.equal(await said.getAttribute("data-say"), "claude-code/t1");
    assert.deepEqual(await view.acts("copy"), []);
    assert.deepEqual(await view.calls("session.send"), []);
  }));
