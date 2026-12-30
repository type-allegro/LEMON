// A paired computer that goes away takes the buttons of what it has and brings them back, and no number
// counts what cannot be answered (docs/canvas-timeline.md section 15.1). Where each thing says which
// computer it is on, and that nothing has a label without a paired computer.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { ASKED, askedThere, keyOf, leave, LONG_NAME, QUESTION, read } from "./paired.ts";
import { lineThere, openFar, STATES } from "./states.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const AWAY = /nas is not connected now\. This is what it had at \d\d:\d\d\./;

async function withFar(state, run) {
  const view = await openFar(harness, state, { language: "en" });
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}
const cardOf = (page, id) => page.locator(`article[data-request="${keyOf(id)}"]`);
const numberOf = async (locator) => Number((await locator.innerText()).match(/\d+/)?.[0] ?? 0);

describe("a computer that goes away", { concurrency: 2 }, () => {
  for (const state of ["canvas", "time"])
    test(`takes the buttons of a card and brings them back (${state})`, () =>
      withFar(STATES[state], async (view, page) => {
        const card = cardOf(page, ASKED);
        if (!(await card.count())) await view.openRequest(keyOf(ASKED));
        await card.waitFor();
        const buttons = await card.getByRole("button").allInnerTexts();
        assert.ok(buttons.some((text) => text.startsWith("Allow once")));
        await leave(view);
        assert.equal(await card.getByRole("button").count(), 0);
        assert.match(await card.innerText(), AWAY);
        await leave(view, false);
        assert.deepEqual(await card.getByRole("button").allInnerTexts(), buttons);
      }));

  test("takes its requests out of the number of the panel", () =>
    withFar(STATES.canvas, async (view, page) => {
      const head = page.locator(".cv-panel header").first();
      const all = await numberOf(head);
      await leave(view);
      assert.equal(await numberOf(head), all - 1);
      await leave(view, false);
      assert.equal(await numberOf(head), all);
    }));

  test("takes its request out of the number of the sheet", () =>
    withFar(STATES.list, async (view, page) => {
      const number = page.locator(".cv-sheet i, .cv-handle i").first();
      const had = await number.count();
      await leave(view);
      assert.equal(await page.locator(".cv-sheet i, .cv-handle i").count(), 0);
      await leave(view, false);
      assert.equal(await number.count(), had);
    }));

  test("turns the message bar off, which keeps the words", () =>
    withFar(STATES.bar, async (view, page) => {
      const field = page.locator(".cv-say").getByRole("textbox");
      await field.fill("Keep the notes short.");
      await leave(view);
      assert.equal(await field.inputValue(), "Keep the notes short.");
      assert.match(await page.locator(".cv-say").innerText(), AWAY);
      await field.press("Control+Enter");
      await read(view);
      assert.deepEqual(await askedThere(view, "session.send"), []);
      await leave(view, false);
      assert.equal(await field.isEditable(), true);
      assert.equal(await field.inputValue(), "Keep the notes short.");
    }));

  for (const state of ["canvas-alone-away", "strip-away", "wide-away"])
    test(`takes the press from the line of a project that is only there (${state})`, () =>
      withFar(STATES[state], async (view, page) => {
        assert.equal(await page.getByRole("button", { name: /thumbnail/ }).count(), 0);
        // The line itself stays.
        assert.equal(
          await page
            .locator(".ui-cut")
            .filter({ hasText: /thumbnail/ })
            .count(),
          1,
        );
        await leave(view, false);
        await lineThere(page).click();
        await cardOf(page, QUESTION).waitFor();
      }));
});

describe("where a thing is", { concurrency: 2 }, () => {
  test("stands on the page with the answers of a request", () =>
    withFar(STATES.ask, async (_, page) => {
      const label = page.locator(".tl-ask-request .where");
      assert.equal(await label.innerText(), LONG_NAME);
      assert.equal(await label.getAttribute("data-tip"), `On ${LONG_NAME}`);
    }));

  for (const [state, place] of [
    ["canvas-step", ".cv-pop"],
    ["time-step", ".tl-right"],
    ["talk", ".tl-talk-head"],
    ["bar-menu", ".ui-menu"],
  ])
    test(`stands beside the agent (${state})`, () =>
      withFar(STATES[state], async (_, page) => {
        const labels = await page.locator(`${place} .where`).allInnerTexts();
        assert.ok(labels.length > 0);
        assert.deepEqual([...new Set(labels)], ["nas"]);
      }));

  test("is told by nothing without a paired computer", async () => {
    for (const scene of ["lite-now", "pro-now", "pro-wide"]) {
      const view = await harness.open({ scene, language: "en" });
      try {
        assert.equal(await view.page.locator(".where").count(), 0, scene);
      } finally {
        await view.close();
      }
    }
  });
});
