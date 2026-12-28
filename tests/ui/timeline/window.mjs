// What the tests of the timeline share: a window that has to stay without an error, what is chosen
// in the workbench, and where things stand in the picture.
import assert from "node:assert/strict";
import { after, before } from "node:test";
import { openHarness } from "../harness.ts";

export const MINUTE = 60_000;

/** Opens windows for the tests of a file. Each runs its test, and expects no error at its end. */
export function windows(options) {
  let harness;
  before(async () => (harness = await openHarness(options)));
  after(() => harness.close());
  return async (opened, run) => {
    const view = await harness.open(opened);
    try {
      // In the lowest window it is there and not seen.
      await view.page.locator(".timeline-content > *").first().waitFor({ state: "attached" });
      await run(view, view.page);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };
}

/** What the person chose in the workbench. */
export const chosen = (page) =>
  page.evaluate(async () => {
    const { at, playing, selected, bottom } = (await window.harness.app.pro()).usePro.getState();
    return { at, playing, selected, bottom };
  });

export const track = (page, key) => page.locator(`[data-track="${key}"]`);
export const clip = (page, key, kind) =>
  track(page, key).locator(`.timeline-clip[data-kind="${kind}"]`).last();
export const button = (page, name) => page.locator(".timeline-bar").getByRole("button", { name });
export const line = (page) => page.getByRole("slider", { name: "Time that is shown" });
export const clock = (page) => page.locator(".timeline-clock").textContent();

/** The place of the first element of a selector in the window. */
export const boxOf = (page, selector) => page.locator(selector).first().boundingBox();
/** Where the line of time stands. */
export const lineAt = async (page) => (await boxOf(page, ".timeline-line")).x;
/** The time at `x` of the window, as the picture has it. */
export const markAt = async (page, label) =>
  (await page.locator(".timeline-mark", { hasText: label }).first().boundingBox()).x;

/** The answers of a host whose newest page has `newest` and which keeps `older` behind it. */
export function pages(project, newest, older) {
  const key = (params) => `app.events ${JSON.stringify({ project, ...params })}`;
  return {
    [key({ limit: 1000 })]: { result: { seq: 1, events: newest, more: true } },
    [key({ before: newest[0].id, limit: 5000 })]: {
      result: { seq: 1, events: older, more: false },
    },
  };
}
