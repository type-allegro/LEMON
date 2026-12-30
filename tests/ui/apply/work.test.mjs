// A work whose result was applied in part, in the tab of its conversation (docs/canvas-timeline.md section
// 14): it reads as applied whatever became of its rest, and one more line says how many files wait and
// leads to their request.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { chosen } from "../talk/scenes.ts";
import { REST } from "./rest.ts";
import { openWork } from "./work.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

async function inWork({ stage, left = 2, ...options }, run) {
  const view = await openWork(harness, { stage, left, ...options });
  try {
    await run(view, view.page, view.page.locator(".tl-talk-work"));
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

describe("a work that was applied in part", { concurrency: 2 }, () => {
  test("says how many files wait, and leads to their request", () =>
    inWork({ stage: "asked" }, async (view, page, work) => {
      assert.equal(await work.getAttribute("data-state"), "applied");
      const text = await work.innerText();
      assert.match(text, /Applied at \d\d:\d\d/);
      assert.match(text, /2 files are waiting as “Apply the rest”/);
      await work.getByRole("button", { name: "See the rest" }).focus();
      await page.keyboard.press("Enter");
      const now = await chosen(view);
      assert.deepEqual([now.page, now.request], ["apply", REST]);
      await page.locator(`.tl-apply-bar[data-request="${REST}"]`).waitFor();
      for (const method of ["coderun.approve", "coderun.reject", "coderun.recheck"])
        assert.deepEqual(await view.calls(method), []);
    }));

  // Checked, blocked or not looked at again since LEMON started: it waits all the same.
  for (const stage of ["checking", "unfit", "failed", "interrupted", "blocked"])
    test(`says so while the rest is ${stage}, and offers nothing of the work itself`, () =>
      inWork({ stage, left: 1 }, async (_, __, work) => {
        assert.equal(await work.getAttribute("data-state"), "applied");
        assert.match(await work.innerText(), /1 file is waiting as “Apply the rest”/);
        assert.doesNotMatch(
          await work.innerText(),
          /Failed|Interrupted|Discard|Try again|Checking/,
        );
      }));

  for (const stage of ["applied", "discarded"])
    test(`has no such line once the rest was ${stage}, and still reads as applied`, () =>
      inWork({ stage }, async (_, __, work) => {
        assert.equal(await work.getAttribute("data-state"), "applied");
        const text = await work.innerText();
        assert.match(text, /Applied at \d\d:\d\d/);
        assert.doesNotMatch(text, /rest|Discarded|Stopped|Failed/);
      }));

  for (const language of ["en", "ko"])
    for (const theme of ["light", "dark"])
      test(`nothing of it is cut, ${language}, ${theme}`, () =>
        inWork(
          { stage: "asked", language, theme, size: { width: 480, height: 640 } },
          async (_, page) => {
            assert.deepEqual(await measure(page, { within: ".tl-talk-work" }), []);
            assert.deepEqual(await measureControls(page, { within: ".tl-talk-work" }), []);
          },
        ));
});
