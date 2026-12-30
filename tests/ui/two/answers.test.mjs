// How two answers side by side are answered: what is asked of the host, and what stays on the screen
// afterwards (docs/desktop.md section 7.14, docs/canvas-timeline.md section 14).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import {
  answered,
  button,
  card,
  FILE,
  PAUSE,
  RUN,
  said,
  SCENES,
  sent,
  STILL,
  VIEWS,
  withTwo,
} from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

// The answers as the card of the request says them: dates of one year as days.
const FIRST = "April 3";
const SECOND = "March 4";
const nameOf = (scene, answer) => `${VIEWS[scene].use} ${answer}`;
const everywhere = (name, run, options = {}) => {
  for (const scene of SCENES)
    test(`${name} (${scene})`, () =>
      withTwo(harness, scene, options, (view, page) => run(view, page, scene)));
};

describe("a version", { concurrency: 4 }, () => {
  everywhere("is taken once, however often it is pressed", async (view, page, scene) => {
    const press = () => button(page, nameOf(scene, SECOND)).dispatchEvent("click");
    await press();
    // Afterwards the button is off or gone.
    if (await button(page, nameOf(scene, SECOND)).count()) await press();
    await page.waitForTimeout(PAUSE);
    if (await button(page, nameOf(scene, SECOND)).count()) await press();
    assert.deepEqual(await sent(view), { run: RUN, path: FILE, choice: { agent: "b" } });
  });

  everywhere(
    "is not taken in the first moment of the view",
    async (view, page, scene) => {
      const first = button(page, nameOf(scene, FIRST));
      await first.waitFor();
      assert.ok(await first.isDisabled());
      await first.dispatchEvent("click");
      await page.locator("[data-example]").first().waitFor();
      await page.waitForTimeout(STILL);
      assert.equal((await view.calls("coderun.resolve")).length, 0);
      assert.ok(await first.isEnabled());
    },
    { still: false },
  );

  everywhere("is marked with who chose it and when, and the buttons are off", async (...given) => {
    const [view, page, scene] = given;
    await button(page, nameOf(scene, FIRST)).click();
    // Before the host tells of it the view knows what it sent.
    await card(page, "Codex").and(page.locator("[data-taken]")).waitFor();
    assert.equal(await card(page, "Claude").and(page.locator("[data-taken]")).count(), 0);
    await answered(view, scene, { taken: "a" });
    await said(page, "You chose at 14:31").waitFor();
    for (const answer of [FIRST, SECOND]) {
      const left = button(page, nameOf(scene, answer));
      if (await left.count()) assert.ok(await left.isDisabled());
    }
    // The request leaves the store a moment later, and the view stays.
    await view.put({ requests: [] });
    await said(page, "You chose at 14:31").waitFor();
    assert.equal(await card(page, "Codex").and(page.locator("[data-taken]")).count(), 1);
    assert.equal(await page.locator("[data-asking]").count(), 0);
  });

  everywhere("that another window took is marked the same", async (view, page, scene) => {
    await answered(view, scene, { taken: "b" });
    await card(page, "Claude").and(page.locator("[data-taken]")).waitFor();
    await said(page, "You chose at 14:31").waitFor();
    assert.equal((await view.calls("coderun.resolve")).length, 0);
  });

  everywhere(
    "that the host does not take can be taken again, and the reason stands there",
    async (view, page, scene) => {
      await button(page, nameOf(scene, FIRST)).click();
      const alert = card(page, "Codex").getByRole("alert");
      await alert.waitFor();
      assert.equal(await alert.innerText(), "The file is being merged.");
      assert.equal(await page.locator("[data-taken]").count(), 0);
      await page.waitForTimeout(PAUSE);
      assert.ok(await button(page, nameOf(scene, FIRST)).isEnabled());
    },
    {
      answers: {
        "coderun.resolve": {
          error: { kind: "conflict", message: "The file is being merged.", code: null },
        },
      },
    },
  );
});

describe("own words", { concurrency: 4 }, () => {
  const words = "Read the day first, and ask when both fit";

  test("have an agent combine both (lite-two)", () =>
    withTwo(harness, "lite-two", {}, async (view, page) => {
      await button(page, "Neither, write my own").click();
      const field = page.getByRole("textbox", { name: "Your own answer" });
      assert.ok(await field.evaluate((one) => one === document.activeElement));
      // Without words the button says what the agent does then.
      assert.ok(await button(page, "Have them combined").isEnabled());
      await field.fill(words);
      await button(page, "Send").click();
      assert.deepEqual(await sent(view), { run: RUN, path: FILE, choice: "agent-merge", words });
      await said(page, "You wrote at 14:31").waitFor();
      await said(page, words).waitFor();
      assert.equal(await page.locator("[data-taken]").count(), 0);
    }));

  test("have an agent combine both (pro-two)", () =>
    withTwo(harness, "pro-two", {}, async (view, page) => {
      const field = page.getByRole("textbox", { name: "Your own answer" });
      assert.ok(await button(page, "Send").isDisabled());
      await field.fill(words);
      await field.press("Enter");
      assert.deepEqual(await sent(view), { run: RUN, path: FILE, choice: "agent-merge", words });
      await said(page, "You wrote at 14:31").waitFor();
      await said(page, words).waitFor();
    }));

  test("that were left half written are there again, also in the other view", () =>
    withTwo(harness, "lite-two", {}, async (view, page) => {
      await button(page, "Neither, write my own").click();
      await page.getByRole("textbox", { name: "Your own answer" }).fill("Read the d");
      await button(page, "Map").click();
      await page.evaluate(async (request) => {
        const { useCanvas } = await window.harness.app.canvas();
        useCanvas.getState().set({ page: { kind: "two", request } });
      }, `${RUN}:${FILE}`);
      const field = page.getByRole("textbox", { name: "Your own answer" });
      assert.equal(await field.inputValue(), "Read the d");
      assert.equal((await view.calls("coderun.resolve")).length, 0);
    }));
});
