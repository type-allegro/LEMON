// What is pressed on a request and on a conversation of a paired computer reaches the host of that
// computer, with the IDs of that host (docs/canvas-timeline.md section 15.1). Read from the log of the
// bridge, in the canvas and in the timeline.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { ASKED, askedHere, askedThere, CLAUDE, CODEX, keyOf, QUESTION, read } from "./paired.ts";
import { lineThere, openFar, STATES } from "./states.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const DONE = { result: {} };
const ANSWERS = Object.fromEntries(
  [
    "approval.decide",
    "question.answer",
    "session.send",
    "session.pause",
    "session.stop",
    "session.resume",
  ].map((method) => [method, DONE]),
);

async function withFar(state, run) {
  const view = await openFar(harness, state, { language: "en", answers: ANSWERS });
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}
const cardOf = (page, id) => page.locator(`article[data-request="${keyOf(id)}"]`);
const button = (within, name) => within.getByRole("button", { name });
/** The one call of this name: it went there, and the host of this computer heard nothing of it. */
async function sentThere(view, method) {
  await read(view);
  const [sent, ...more] = await askedThere(view, method);
  assert.deepEqual(more, []);
  assert.deepEqual(await askedHere(view, method), []);
  assert.ok(sent, `${method} did not reach the paired computer`);
  return sent;
}

describe("a request of a project that both computers have", { concurrency: 2 }, () => {
  for (const state of ["canvas-alone", "time-alone"])
    test(`is answered on its card (${state})`, () =>
      withFar(STATES[state], async (view, page) => {
        assert.equal(await cardOf(page, ASKED).locator(".cd-who .where").innerText(), "nas");
        await button(cardOf(page, ASKED), /^Allow once/).click();
        const { approval, decision } = await sentThere(view, "approval.decide");
        assert.deepEqual([approval, decision], [ASKED, "allow"]);
      }));

  test("is answered by its ID, not as the request of this computer that has the same one", () =>
    withFar(STATES.canvas, async (view, page) => {
      const card = cardOf(page, ASKED);
      await button(card, /^Deny/).click();
      await card.getByRole("textbox").fill("The notes are not ready.");
      await button(card, /^Deny/).click();
      const { approval, decision, reason } = await sentThere(view, "approval.decide");
      assert.deepEqual([approval, decision], [ASKED, "deny"]);
      assert.equal(reason, "The notes are not ready.");
    }));
});

describe("a request of a project that is only there", { concurrency: 2 }, () => {
  for (const state of ["canvas", "time-alone", "wide-alone", "strip"])
    test(`is answered from its line (${state})`, () =>
      withFar(STATES[state], async (view, page) => {
        const shown = () =>
          page.evaluate(async () => (await window.harness.app.view()).useView.getState().project);
        const project = await shown();
        await lineThere(page).click();
        const card = cardOf(page, QUESTION);
        await card.waitFor();
        // There is no project here to go to.
        assert.equal(await shown(), project);
        await card.getByText("256 px").click();
        const { question, option } = await sentThere(view, "question.answer");
        assert.deepEqual([question, option], [QUESTION, 0]);
      }));

  test("goes back into its line with the focus", () =>
    withFar(STATES["canvas-there"], async (_, page) => {
      await button(cardOf(page, QUESTION), "Close").click();
      await cardOf(page, QUESTION).waitFor({ state: "detached" });
      const focused = await page.evaluate(() => document.activeElement?.textContent ?? "");
      assert.match(focused, /thumbnail/);
    }));

  test("closes with Escape above the bar of the wide timeline", () =>
    withFar(STATES["wide-there"], async (_, page) => {
      await page.keyboard.press("Escape");
      await cardOf(page, QUESTION).waitFor({ state: "detached" });
      await lineThere(page).waitFor();
    }));
});

describe("a conversation there", { concurrency: 2 }, () => {
  test("gets a message from the bar of the canvas", () =>
    withFar(STATES.bar, async (view, page) => {
      const field = page.locator(".cv-say").getByRole("textbox");
      await field.fill("Keep the notes short.");
      await field.press("Control+Enter");
      const { session, text } = await sentThere(view, "session.send");
      assert.equal(text, "Keep the notes short.");
      assert.ok([21, 22].includes(session), `session ${session} is one of that host`);
    }));

  for (const [name, method] of [
    [/^Pause/, "session.pause"],
    [/^Stop/, "session.stop"],
  ])
    test(`${method} from the conversation tab`, () =>
      withFar(STATES.talk, async (view, page) => {
        await button(page.locator(".tl-talk"), name).first().click();
        // Stopping asks once more where it does so for a conversation of this computer.
        const again = page.getByRole("dialog").getByRole("button", { name });
        if (await again.count()) await again.click();
        assert.equal((await sentThere(view, method)).session, 21, CLAUDE);
      }));

  test("goes on at its own host after it ended", () =>
    withFar(STATES["canvas-ended"], async (view, page) => {
      await button(page.locator(".cv-panel"), "Go on here").first().click();
      const { session } = await sentThere(view, "session.resume");
      assert.ok([21, 22].includes(session), `${CLAUDE} or ${CODEX}`);
    }));
});
