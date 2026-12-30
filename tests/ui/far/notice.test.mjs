// The line under the title bar about a conversation of a paired computer (docs/canvas-timeline.md
// section 15.1): it says which computer that is on, and nothing in it is pressed while it is away.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { askedHere, askedThere, leave, LONG_NAME, read } from "./paired.ts";
import { openFar, STATES } from "./states.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

async function withNotice(state, run) {
  const answers = { "session.send": { result: {} } };
  const view = await openFar(harness, STATES[state], { language: "en", answers });
  try {
    await run(view, view.page.locator(".ui-notice"));
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}
const start = (notice) => notice.getByRole("button", { name: "Start" });

describe("a plan that nobody started", { concurrency: 2 }, () => {
  test("says which computer its conversation is on, and starts there", () =>
    withNotice("proposed", async (view, notice) => {
      assert.equal(await notice.locator(".where").innerText(), "nas");
      await start(notice).click();
      await read(view);
      assert.equal((await askedThere(view, "session.send")).length, 1);
      assert.deepEqual(await askedHere(view, "session.send"), []);
    }));

  test("cannot be started while that computer is away, and can again when it is back", () =>
    withNotice("proposed", async (view, notice) => {
      const isOff = () =>
        start(notice).evaluate((one) => one.disabled || one.ariaDisabled === "true");
      assert.equal(await isOff(), false);
      await leave(view);
      assert.equal(await isOff(), true);
      await start(notice).click({ force: true });
      await read(view);
      assert.deepEqual(await askedThere(view, "session.send"), []);
      await leave(view, false);
      assert.equal(await isOff(), false);
    }));

  test("has no label for a conversation of this computer, and nothing in its place", () =>
    withNotice("proposed-here", async (_, notice) => {
      await start(notice).waitFor();
      assert.equal(await notice.locator(".where").count(), 0);
      assert.equal(await notice.locator("p:empty").count(), 0);
    }));

  test("has the label in a narrow window too, where a long name is cut", () =>
    withNotice("proposed-small", async (_, notice) => {
      const label = notice.locator(".where");
      assert.equal(await label.isVisible(), true);
      assert.equal(await label.getAttribute("data-tip"), `On ${LONG_NAME}`);
    }));
});

test("a conversation that ended says which computer it was on", () =>
  withNotice("canvas-ended", async (_, notice) => {
    assert.equal(await notice.locator(".where").innerText(), "nas");
  }));
