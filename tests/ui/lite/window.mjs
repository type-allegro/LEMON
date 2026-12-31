// What the tests of Lite share: a window that has to stay without an error, where the blocks stand,
// and a film of a movement.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openHarness } from "../harness.ts";
import { addressOf, sampleOf } from "../sample.ts";

export const PROJECT = "w-expense-cli";
export const MINUTE = 60_000;

/** Opens windows for the tests of a file. Each runs its test, and expects no error at its end. */
export function windows() {
  let harness;
  before(async () => (harness = await openHarness()));
  after(() => harness.close());
  return async (options, run) => {
    const view = await harness.open(options);
    try {
      await view.page.locator(".lite > *").first().waitFor();
      await run(view, view.page);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };
}

/** What the host knows at another moment of the drafts. */
export const momentOf = (address) => sampleOf(addressOf(address), "en");
/** Goes on to another moment, as an agent's report would. */
export const goTo = (view, address, change) => {
  const { state, plans } = momentOf(address);
  change?.(plans[PROJECT], state);
  const { requests, calls } = state;
  return view.put({ requests, calls }, { [PROJECT]: plans[PROJECT] });
};
/** The plan on screen, changed. */
export const alter = async (view, change) => {
  const plan = await view.page.evaluate((id) => window.harness.sample.plans[id], PROJECT);
  change(plan);
  await view.put({}, { [PROJECT]: plan });
};
export const stepOf = (plan, id) => plan.steps.find((step) => step.id === id);

export const block = (page, id) => page.locator(`[data-block="${id}"]`);
export const face = (page, id) => block(page, id).locator(".lite-face");
export const more = (page) => page.locator(".lite-more");

/** Where every block stands in the window. */
export const places = (page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll(".lite-world > ul [data-block], .lite-world > ol [data-block]")]
        .map((element) => [element.dataset.block, element.getBoundingClientRect()])
        .map(([id, { x, y, width, height }]) => [id, { x, y, width, height }]),
    ),
  );
/** Waits until nothing on the map moves. */
export const rest = (page) =>
  page.evaluate(async () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const look = () =>
      [...document.querySelectorAll("[data-block], .lite-panel")]
        .map((element) => Object.values(element.getBoundingClientRect().toJSON()).join(" "))
        .join("\n");
    let last = null;
    for (let same = 0; same < 4;) {
      await frame();
      const now = look();
      same = now === last ? same + 1 : 0;
      last = now;
    }
  });

/**
 * Films the blocks and the panel, a picture for each frame, until `stop` is called. What is drawn in
 * a frame is written by callbacks after this one, so it is read at the begin of the next frame and
 * counts with the time of its own: how late the test looked says nothing.
 */
export async function film(page) {
  await page.evaluate(async () => {
    const pictures = [];
    let request = 0;
    let drawn = null;
    const look = () => {
      const blocks = {};
      for (const element of document.querySelectorAll("[data-block]")) {
        const { x, y, width, height } = element.getBoundingClientRect();
        const seen = element.checkVisibility() ? Number(getComputedStyle(element).opacity) : 0;
        blocks[element.dataset.block] = { x, y, width, height, seen };
      }
      const panel = document.querySelector(".lite-panel")?.getBoundingClientRect().x ?? null;
      pictures.push({ at: drawn, blocks, panel });
    };
    const shoot = (at) => {
      // Asked for first, it stays before the callbacks of the page in every frame.
      request = requestAnimationFrame(shoot);
      if (drawn !== null) look();
      drawn = at;
    };
    request = requestAnimationFrame(shoot);
    window.film = () => (cancelAnimationFrame(request), look(), pictures);
    // The first picture shows how it stood before.
    while (pictures.length === 0) await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  return () => page.evaluate(() => window.film());
}
/** The pictures from the first to the last in which a value changed, one more on each side. */
export function moving(pictures, valueOf) {
  const values = pictures.map(valueOf);
  const changed = values.flatMap((value, i) => (i > 0 && value !== values[i - 1] ? [i] : []));
  if (changed.length === 0) return { values: [], times: [], took: 0, first: null };
  const [first, last] = [changed[0] - 1, changed.at(-1)];
  const times = pictures.slice(first, last + 1).map(({ at }) => at);
  return { values: values.slice(first, last + 1), times, took: times.at(-1) - times[0], first };
}

/**
 * A test of the time between two frames goes by two of up to three rounds, each in a window of its
 * own: another program on this computer can spoil one, and one lucky round does not hide two bad ones.
 * With a reason to skip it, it says that and runs no round.
 */
export const timed = (name, round, skip = false) =>
  test(name, { skip }, async () => {
    const bad = [];
    for (let good = 0; good < 2;) {
      try {
        await round();
        good += 1;
      } catch (error) {
        bad.push(error);
        if (bad.length === 2) throw error;
      }
    }
    if (bad.length > 0) console.log(`${name}: one round of three did not go by, ${bad[0].message}`);
  });
