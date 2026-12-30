// When two answers cannot be answered: the host is away, an earlier moment is looked at, the work was
// thrown away. And the other files of the same work that wait.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { storyOf } from "../story/host.ts";
import { answered, button, card, FILE, RUN, said, SCENES, VIEWS, withTwo } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Every button that answers, and the field: all are off or not there. */
async function nothingAnswers(view, page, scene) {
  for (const answer of ["April 3", "March 4"]) {
    const one = button(page, `${VIEWS[scene].use} ${answer}`);
    if ((await one.count()) === 0) continue;
    assert.ok(await one.isDisabled(), answer);
    await one.dispatchEvent("click");
  }
  for (const name of ["Neither, write my own", "Send"]) {
    const one = button(page, name);
    if (await one.count()) assert.ok(await one.isDisabled(), name);
  }
  // Nothing is yellow.
  assert.equal(await page.locator("[data-asking]").count(), 0);
  assert.equal((await view.calls("coderun.resolve")).length, 0);
}

describe("nothing can be answered", { concurrency: 3 }, () => {
  for (const scene of SCENES) {
    test(`while the host is away, and the last state stays (${scene})`, () =>
      withTwo(harness, scene, {}, async (view, page) => {
        await view.send({ type: "host", host: { state: "away" } });
        await said(page, "No updates since 14:31").waitFor();
        await said(page, "You cannot answer here until it reconnects.").waitFor();
        await nothingAnswers(view, page, scene);
        assert.equal(await card(page, "Codex").locator("[data-example]").count(), 3);

        await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
        await page.locator("[data-asking]").waitFor();
        assert.ok(await button(page, `${VIEWS[scene].use} April 3`).isEnabled());
      }));

    test(`when the whole work was thrown away (${scene})`, () =>
      withTwo(harness, scene, {}, async (view, page) => {
        await answered(view, scene, { taken: null, how: "denied", text: "Thrown away" });
        await said(page, "Thrown away").waitFor();
        await nothingAnswers(view, page, scene);
        assert.equal(await page.locator("[data-taken]").count(), 0);
      }));

    test(`about a request nobody knows, and the view can be left (${scene})`, () =>
      withTwo(
        harness,
        scene,
        { still: false, change: ({ state }) => (state.requests = []) },
        async (_view, page) => {
          await said(page, "This request is no longer open").waitFor();
          await button(page, VIEWS[scene].leave.en).click();
          await page.locator(VIEWS[scene].root).waitFor({ state: "detached" });
        },
      ));
  }

  test("at an earlier moment, and back to now it can", () =>
    withTwo(harness, "pro-two", {}, async (view, page) => {
      const look = (minutes) =>
        page.evaluate(async (minutes) => {
          const { useTimeline } = await window.harness.app.timeline();
          useTimeline.getState().set({ at: minutes && Date.now() - minutes * 60_000 });
        }, minutes);
      const clips = page.getByRole("img", { name: /13:52 to/ });
      assert.equal(await clips.count(), 2);
      await look(20);
      await said(page, "You are viewing an earlier time. Go back to now to answer").waitFor();
      await nothingAnswers(view, page, "pro-two");
      // The work as it was at 14:11.
      await page
        .getByRole("img", { name: /13:52 to 14:11/ })
        .first()
        .waitFor();
      assert.equal(await said(page, "19 min").count(), 2);
      await button(page, "Back to now").click();
      await page.locator("[data-asking]").waitFor();
      assert.ok(await button(page, "Choose April 3").isEnabled());
    }));

  test("and what was chosen since is not known at an earlier moment", () =>
    withTwo(harness, "pro-two", {}, async (view, page) => {
      await answered(view, "pro-two", { taken: "a" });
      await said(page, "You chose at 14:31").waitFor();
      await page.evaluate(async () => {
        const { useTimeline } = await window.harness.app.timeline();
        useTimeline.getState().set({ at: Date.now() - 60_000 });
      });
      await said(page, /You are viewing an earlier time/).waitFor();
      assert.equal(await page.locator("[data-taken]").count(), 0);
      assert.equal(await said(page, "Answered").count(), 0);
      await nothingAnswers(view, page, "pro-two");
    }));
});

describe("the other files that wait", { concurrency: 2 }, () => {
  const OTHER = "src/core/dates.mjs";
  const LAST = "src/core/money.mjs";
  const { result } = storyOf("lite-two", "en").host.answer("app.compare", { run: RUN, path: FILE });
  const files = [FILE, OTHER, LAST].map((path) => ({ path, taken: null }));
  for (const scene of SCENES)
    test(`are counted, and the next one is a press away (${scene})`, () =>
      withTwo(
        harness,
        scene,
        {
          change({ state }) {
            const asked = state.requests.find(({ kind }) => kind === "conflict");
            state.requests.push({
              ...structuredClone(asked),
              ...{ id: `${RUN}:${OTHER}`, at: asked.at + 1000 },
              title: { code: "ask.title.which", args: { name: "monthOf()" }, text: "" },
              detail: { ...structuredClone(asked.detail), path: OTHER },
            });
          },
          answers: { "app.compare": { result: { ...result, files } } },
        },
        async (view, page) => {
          await said(page, "2 more files to answer").waitFor();
          await button(page, "Next file").click();
          await page.getByRole("heading", { name: "Which monthOf()?" }).waitFor();
          assert.equal((await view.calls("app.compare")).at(-1).path, OTHER);
          // From there the first one is the next.
          await said(page, "2 more files to answer").waitFor();
          await button(page, "Next file").click();
          await page.getByRole("heading", { name: "What should 03/04/2026 give?" }).waitFor();
        },
      ));
});
