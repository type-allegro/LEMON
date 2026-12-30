// The other levels of the zoom of the canvas in a window without a frame, for their tests.
import assert from "node:assert/strict";
import { settled, windows } from "../canvas/window.mjs";

/** The steps of the story as they are read: down each feature. */
export const ORDER = "b1 b2 b3 b4 b5 d1 d2 c1 c2 c3 c4 s1 s2 s3 s4";

/** What the person chose on the canvas. */
export const chosen = (page) =>
  page.evaluate(async () => {
    const { useCanvas } = await window.harness.app.canvas();
    const { zoom, place, step, focus, page } = useCanvas.getState();
    return { zoom, place, step, focus, page };
  });
export const choose = (page, change) =>
  page.evaluate(
    async (change) => (await window.harness.app.canvas()).useCanvas.getState().set(change),
    change,
  );

export const card = (page, id) => page.locator(`.cv-l-world button[data-feature="${id}"]`);
export const step = (page, id) => page.locator(`.cv-l-world [data-step="${id}"]`);
/** The part that has the focus: the ID of its step or its feature. */
export const focused = (page) =>
  page.evaluate(() => {
    const part = document.activeElement?.closest("[data-step], [data-feature]");
    return part?.dataset.step ?? part?.dataset.feature ?? null;
  });

/** Opens a scene with its level drawn, or with what else is chosen in it. */
export function levels() {
  const inWindow = windows();
  return (options, use) => {
    const { choice, ...rest } = options;
    return inWindow(rest, async (view, page) => {
      await page.locator(".cv > *").first().waitFor();
      if (choice) await choose(page, choice);
      await page.locator(".cv-l-world").waitFor();
      await settled(view);
      await use(page, view);
      assert.deepEqual(view.problems, []);
    });
  };
}
