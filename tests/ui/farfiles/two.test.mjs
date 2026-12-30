// Two answers of work on a paired computer (docs/canvas-timeline.md sections 14 and 15.3): both views
// read them from there, name that computer, and send the answer to it.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { settled } from "../tabs/open.ts";
import { LONG_NAME, REQUEST_KEY, RUN, THERE } from "./far.ts";
import { askedHere, askedThere, setAway, withFar } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const AT_ONCE = { concurrency: 4 };
/** Longer than the time in which a view that just came takes no press. */
const STILL = 480;
const VIEWS = {
  "lite-two": { root: ".cv-two", held: ".cv-two-held", use: /^Use April 3/ },
  "pro-two": { root: ".tl-two", held: ".tl-two-held", use: /^Choose April 3/ },
};
const PATH = "src/io/csv.mjs";

const inView = (scene, { name, ...options }, run) =>
  withFar(harness, { scene, ...options, far: { two: true, name } }, async (view, page) => {
    await page.evaluate(async (request) => {
      const { canvas, timeline } = window.harness.app;
      (await canvas()).useCanvas.getState().set({ page: { kind: "two", request } });
      (await timeline()).useTimeline.getState().set({ page: "two", request });
    }, REQUEST_KEY);
    await page.locator(`${VIEWS[scene].root} [data-example]`).first().waitFor();
    await page.waitForTimeout(STILL);
    await settled(view);
    await run(view, page);
  });

/** The marks of the agents that show with their colour. */
const colouredMarks = (root) =>
  root.locator(".kit-ag").evaluateAll(
    (marks) =>
      marks.filter((mark) => {
        for (let one = mark; one; one = one.parentElement)
          if (getComputedStyle(one).filter === "grayscale(1)") return false;
        return true;
      }).length,
  );

for (const [scene, { root, held, use }] of Object.entries(VIEWS))
  describe(`two answers there, ${scene}`, AT_ONCE, () => {
    test("are read from that computer, which the head names", () =>
      inView(scene, {}, async (view, page) => {
        assert.deepEqual((await askedThere(view, "app.compare"))[0], { run: RUN, path: PATH });
        const [listed] = await askedThere(view, "coderun.list");
        assert.equal(listed.workspace, THERE);
        const whole = page.getByRole("button", { name: "Full code" }).first();
        await whole.click();
        await settled(view);
        assert.deepEqual((await askedThere(view, "changes.file"))[0], {
          ...{ workspace: THERE, scope: { run: RUN }, path: PATH },
        });
        assert.equal((await askedHere(view, "app.compare")).length, 0);
        assert.equal(await page.locator(`${root} .where-name`).innerText(), "nas");
      }));

    test("are answered there", () =>
      inView(scene, {}, async (view, page) => {
        await page.getByRole("button", { name: use }).click();
        await settled(view);
        const [{ command, ...sent }, ...more] = await askedThere(view, "coderun.resolve");
        assert.equal(more.length, 0);
        assert.match(command, /^[0-9a-f-]{36}$/);
        assert.deepEqual(sent, { run: RUN, path: PATH, choice: { agent: "a" } });
        assert.equal((await askedHere(view, "coderun.resolve")).length, 0);
      }));

    test("stay without colour while it is away, and take no answer", () =>
      inView(scene, {}, async (view, page) => {
        await setAway(view, true);
        const button = page.getByRole("button", { name: use });
        assert.equal(await button.isDisabled(), true);
        assert.match(await page.locator(held).innerText(), /nas is not connected now/);
        assert.equal(await page.locator("[data-asking]").count(), 0);
        assert.ok((await page.locator(`${root} [data-example]`).count()) > 0);
        assert.equal(await colouredMarks(page.locator(root)), 0);
        assert.equal((await askedThere(view, "coderun.resolve")).length, 0);
        await setAway(view, false);
        assert.equal(await page.locator(held).count(), 0);
        assert.equal(await button.isEnabled(), true);
      }));

    test("have room for a long name of it", () =>
      inView(scene, { name: LONG_NAME }, async (view, page) => {
        const name = page.locator(`${root} .where-name`);
        assert.ok(await name.evaluate((one) => one.scrollWidth > one.clientWidth));
        assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
      }));
  });
