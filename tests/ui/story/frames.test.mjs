// What the frames of the canvas and the timeline do by themselves (docs/canvas-timeline.md section 2,
// docs/design/canvas-timeline/SPEC.md 8.13 and chapter 13): the menu of the projects opens the day of
// all projects in Pro, Esc closes one thing at a time, and the tabs of Pro have room in the title bar.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";

const timeline = (view) =>
  view.page.evaluate(async () => {
    const { page, at, wide } = (await window.harness.app.timeline()).useTimeline.getState();
    return { page, at: at !== null, wide };
  });
const setTimeline = (view, change) =>
  view.page.evaluate(
    async (chosen) => (await window.harness.app.timeline()).useTimeline.getState().set(chosen),
    change,
  );
const canvas = (view) =>
  view.page.evaluate(async () => {
    const { page, wide } = (await window.harness.app.canvas()).useCanvas.getState();
    return { page: page?.kind ?? null, wide };
  });
const menu = (view) => view.page.getByRole("button", { name: /^Project: / });

describe("the frames", { concurrency: 2 }, () => {
  let harness;
  before(async () => (harness = await openHarness()));
  after(() => harness.close());

  test("the menu of the projects opens the day of all projects, and a project closes it", async () => {
    const view = await harness.open({ scene: "pro-now", language: "en" });
    try {
      await menu(view).click();
      await view.page.getByRole("menuitemcheckbox", { name: "Today in all projects" }).click();
      assert.equal((await timeline(view)).page, "day");
      assert.equal(await menu(view).getAttribute("aria-label"), "Project: All projects");

      await menu(view).click();
      const rows = view.page.getByRole("menuitemcheckbox");
      assert.equal(
        await rows.filter({ hasText: "Today in all projects" }).getAttribute("aria-checked"),
        "true",
      );
      // No project is the chosen one while the day of all of them is shown.
      const here = rows.filter({ hasText: "expense-cli" }).first();
      assert.equal(await here.getAttribute("aria-checked"), "false");
      await here.click();
      assert.equal((await timeline(view)).page, null);
      assert.equal(await menu(view).getAttribute("aria-label"), "Project: expense-cli");
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  });

  test("Lite has no day of all projects", async () => {
    const view = await harness.open({ scene: "lite-now", language: "en" });
    try {
      await menu(view).click();
      await view.page.getByRole("menuitemcheckbox").first().waitFor();
      assert.equal(await view.page.getByText("Today in all projects").count(), 0);
    } finally {
      await view.close();
    }
  });

  test("Esc closes a view, then the earlier moment, then the large timeline", async () => {
    const view = await harness.open({ scene: "pro-rewind", language: "en" });
    try {
      await menu(view).waitFor();
      await setTimeline(view, { page: "drift", wide: true });
      assert.deepEqual(await timeline(view), { page: "drift", at: true, wide: true });
      await view.page.keyboard.press("Escape");
      assert.deepEqual(await timeline(view), { page: null, at: true, wide: true });
      await view.page.keyboard.press("Escape");
      assert.deepEqual(await timeline(view), { page: null, at: false, wide: true });
      await view.page.keyboard.press("Escape");
      assert.deepEqual(await timeline(view), { page: null, at: false, wide: false });
    } finally {
      await view.close();
    }
  });

  for (const width of [724, 860, 1100])
    test(`at ${width} the tabs of the title bar lie over nothing and can all be pressed`, async () => {
      const view = await harness.open({
        ...{ scene: "pro-now", language: "en" },
        size: { width, height: 700 },
      });
      try {
        const edges = (selector) =>
          view.page.locator(selector).evaluate((one) => {
            const { left, right } = one.getBoundingClientRect();
            return { left, right };
          });
        const [start, tabs, end] = await Promise.all(
          [".ui-title-start > :last-child", ".ui-title > .tl-tabs", ".ui-title-end"].map(edges),
        );
        assert.ok(start.right <= tabs.left && tabs.right <= end.left);
        // In a window with the room they stand in its middle.
        if (width >= 1100) assert.ok(Math.abs((tabs.left + tabs.right) / 2 - width / 2) <= 1);
        await view.page.getByRole("button", { name: "Saved answers" }).click({ timeout: 2000 });
        assert.deepEqual(view.problems, []);
      } finally {
        await view.close();
      }
    });

  // What went wrong is said once: where the screen has its own words, no line stands above it.
  for (const [scene, own, line] of [
    ["lite-ended", "Chat ended at 14:52", 0],
    ["pro-ended", "Chat ended at 14:52", 0],
    ["lite-offline", "No updates since 14:31", 0],
    // The workbench has no note of its own for a host that is away.
    ["pro-offline", "No updates since 14:31", 1],
  ])
    test(`${scene} says it ${line ? "in the line of the app too" : "without a line above"}`, async () => {
      const view = await harness.open({ scene, language: "en" });
      try {
        await view.page.getByText(own).first().waitFor();
        assert.equal(await view.page.locator(".ui-notice").count(), line);
        assert.deepEqual(view.problems, []);
      } finally {
        await view.close();
      }
    });

  test("Esc leaves a view of the canvas", async () => {
    const view = await harness.open({ scene: "lite-two", language: "en" });
    try {
      await menu(view).waitFor();
      assert.equal((await canvas(view)).page, "two");
      await view.page.keyboard.press("Escape");
      assert.equal((await canvas(view)).page, null);
    } finally {
      await view.close();
    }
  });
});
