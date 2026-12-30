// What the tests of both views need: a scene of the story with the view open in it, and what the
// person chose there.
import assert from "node:assert/strict";
import { measure, measureControls } from "../measure.ts";

export const LOOKS = ["en", "ko"].flatMap((language) =>
  ["light", "dark"].map((theme) => ({ language, theme })),
);
/** Pages that are open at the same time. The computer has other work too. */
export const AT_ONCE = 4;

/** Changes what is chosen in the timeline, as another part of it does. */
export const choose = (view, change) =>
  view.page.evaluate(async (change) => {
    (await window.harness.app.timeline()).useTimeline.getState().set(change);
  }, change);

export const chosen = (view, ...names) =>
  view.page.evaluate(async (names) => {
    const all = (await window.harness.app.timeline()).useTimeline.getState();
    return names.map((name) => all[name]);
  }, names);

/** Opens a scene with a view in it, and closes it again. The page may not have said an error. */
export async function withView(harness, { shown, ...options }, run) {
  const view = await harness.open({ language: "ko", ...options });
  try {
    if (shown) await choose(view, shown);
    await view.page.locator(".tl-foot").waitFor();
    await run(view);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

/** Nothing is cut, covered or hard to read, and every control has a name and a focus to be seen. */
export async function isWhole({ page }) {
  const within = ".tl";
  assert.deepEqual(await measure(page, { within, quiet: ":disabled" }), []);
  assert.deepEqual(await measureControls(page, { within }), []);
}

export const textsOf = (view, of) => view.page.locator(of).allTextContents();
export const button = (view, name) => view.page.getByRole("button", { name, exact: true });

/** The boxes of all elements of a kind, for what may not lie on each other. */
export const boxesOf = (view, of) =>
  view.page.locator(of).evaluateAll((all) =>
    all.map((one) => {
      const { left, top, right, bottom } = one.getBoundingClientRect();
      return { left, top, right, bottom };
    }),
  );

export function areApart(boxes) {
  boxes.forEach((a, i) =>
    boxes.slice(i + 1).forEach((b) => {
      const isOn = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      assert.ok(!isOn, `${JSON.stringify(a)} lies on ${JSON.stringify(b)}`);
    }),
  );
}
