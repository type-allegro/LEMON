// The canvas in a window without a frame, for the tests of its board and of its plan.
import { after, before } from "node:test";
import { openHarness } from "../harness.ts";

/** The project of the story of the reference. */
export const PROJECT = "w-expense-cli";
/** High enough that no block lies below the pills. */
export const TALL = { width: 1440, height: 1040 };

/** A window for each test, closed when it is over. */
export function windows() {
  let harness;
  before(async () => (harness = await openHarness()));
  after(() => harness.close());
  return async (options, use) => {
    const view = await harness.open(options);
    try {
      await use(view, view.page);
    } finally {
      await view.close();
    }
  };
}

/** Waits until nothing more is asked for and everything stands. */
export async function settled({ page, log }) {
  let [asked, last] = [(await log()).length, -1];
  while (asked !== last) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    [asked, last] = [(await log()).length, asked];
  }
  // A request card answers nothing for 0.42 s after it came, and its buttons are pale meanwhile.
  if ((await page.locator(".cd-card").count()) > 0) await page.waitForTimeout(480);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
}

/**
 * The cursors let the pointer through to the blocks below them. Without that a measurement sees what
 * they cover, and that nothing covers them.
 */
export const holdCursors = (page) =>
  page.locator(".cv-cursor").evaluateAll((all) => {
    for (const one of all) one.style.pointerEvents = "auto";
  });

export const block = (page, id) => page.locator(`.cv-world [data-step="${id}"]`);

/** Where the plan stands on the board. */
export const place = (page) =>
  page.locator(".cv-moves").evaluate((world) => {
    const { m41, m42 } = new DOMMatrix(getComputedStyle(world).transform);
    return { x: m41, y: m42 };
  });

/** A point of the board where nothing stands, left of the plan and clear of the panel. */
export const EMPTY = { x: 60, y: 660 };
