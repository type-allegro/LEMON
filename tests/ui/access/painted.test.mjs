// The ring of the focus is seen whole on every side (docs/desktop.md section 15.4): not under what the
// element draws inside of it, not outside of the window, not under the words at the pointer.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { painted } from "./painted.ts";
import { openShot, WINDOWS } from "./windows.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** What of a ring is not there, in words. */
const gaps = ({ name, ...sides }) =>
  Object.entries(sides)
    .filter(([, share]) => share < 0.98)
    .map(([side, share]) => `${name}: ${Math.round(share * 100)} % of the ${side}`);

/** Tab until the first stop comes again, then F6 through the regions. */
async function walk(page, look) {
  await page.evaluate(() => document.activeElement?.blur());
  const here = () =>
    page.evaluate(() => {
      const all = (window.stops ??= new Map());
      const one = document.activeElement;
      if (!all.has(one)) all.set(one, all.size);
      return all.get(one);
    });
  let first = null;
  for (let i = 0; i < 160; i += 1) {
    await page.keyboard.press("Tab");
    const stop = await here();
    if (stop === first) break;
    first ??= stop;
    await look("Tab");
  }
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press("F6");
    await look("F6");
  }
}

describe("the ring of the focus is whole", { concurrency: 4 }, () => {
  /** The windows in which something reaches the edge of what has the focus. */
  const NAMES = [
    "lite-text",
    "lite-lost",
    "lite-small",
    "lite-names-small",
    "pro-calm",
    "pro-two",
    "pro-decisions",
    "pro-long",
    "pro-records-full",
    "pro-small",
  ];
  for (const name of NAMES)
    test(`at every stop of ${name}`, async () => {
      const shot = WINDOWS.find((one) => one.name === name);
      assert.ok(shot, `table.ts has no window ${name}`);
      const view = await openShot(harness, shot);
      const seen = new Map();
      try {
        await walk(view.page, async () => {
          const ring = await painted(view.page);
          if (ring && !seen.has(ring.name)) seen.set(ring.name, gaps(ring));
        });
        assert.deepEqual([...seen.values()].flat(), []);
        assert.ok(seen.size >= 5, `only ${seen.size} rings were found`);
        assert.deepEqual(view.problems, []);
      } finally {
        await view.close();
      }
    });

  test("around the map of Lite, once the last request was answered with the keys", async () => {
    const view = await harness.open({ address: "lite:run" });
    const { page } = view;
    try {
      const map = page.locator(".lite-map");
      await map.waitFor();
      await page.keyboard.press("Tab");
      await map.evaluate((one) => one.focus());
      const ring = await painted(page);
      assert.ok(ring, "the map has no ring");
      assert.deepEqual(gaps(ring), []);
    } finally {
      await view.close();
    }
  });
});
