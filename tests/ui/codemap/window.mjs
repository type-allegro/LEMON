// What the tests of the map in Pro share: a window that has to stay without an error, and where the
// files stand in it.
import assert from "node:assert/strict";
import { after, before } from "node:test";
import { openHarness } from "../harness.ts";

/** Opens windows for the tests of a file. Each runs its test, and expects no error at its end. */
export function windows() {
  let harness;
  before(async () => (harness = await openHarness()));
  after(() => harness.close());
  return async (options, run) => {
    const view = await harness.open({ address: "pro:ask", ...options });
    try {
      await view.page.locator(".pro-centre").waitFor();
      await run(view, view.page);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };
}

export const canvas = (page) => page.locator(".map-canvas");
/** A file as it is drawn. */
export const file = (page, path) => page.locator(`.map-world [data-path="${path}"]`);
export const zoom = (page) => page.getByRole("group", { name: "Zoom" }).getByRole("button").nth(1);
const step = (name) => (page) =>
  page.getByRole("group", { name: "Zoom" }).getByRole("button", { name });
export const zoomIn = step("Zoom in");
export const zoomOut = step("Zoom out");
export const level = (page) =>
  page.evaluate(() => document.querySelector(".map-world").className.split("map-at-")[1]);
export const transform = (page) =>
  page.evaluate(() => document.querySelector(".map-world").style.transform);

/** Where a file is in the window. */
export const placeOf = async (page, path) => {
  const box = await file(page, path).boundingBox();
  assert.ok(box, `${path} is on the map`);
  return box;
};
export const middleOf = ({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 });
/** Whether all of `inner` is inside `outer`. */
export const isInside = (inner, outer) =>
  inner.x >= outer.x - 0.5 &&
  inner.y >= outer.y - 0.5 &&
  inner.x + inner.width <= outer.x + outer.width + 0.5 &&
  inner.y + inner.height <= outer.y + outer.height + 0.5;

/** The file the keys stand at, as a screen reader hears it. */
export const cursor = (page) =>
  page.evaluate(() => {
    const id = document.querySelector(".map-canvas").getAttribute("aria-activedescendant");
    return document.getElementById(id)?.textContent ?? null;
  });
/** What the person selected. */
export const selected = (page) =>
  page.evaluate(async () => (await window.harness.app.pro()).usePro.getState().selected);

/** Waits until `read` answers what `check` accepts, or says what it answered last. */
export async function until(read, check, what) {
  let last;
  for (let i = 0; i < 60; i++) {
    last = await read();
    if (check(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`${what}: ${JSON.stringify(last)}`);
}
