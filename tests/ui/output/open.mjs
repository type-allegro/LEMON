// What the tests and the pictures of the commands share: a scene of the reference with commands of a
// step, and the ways to the places that show them.
import assert from "node:assert/strict";
import { settled } from "../bench/open.ts";
import { time } from "../story/engine.ts";
import { answersOf, commandOf, FIRST, linesOf, LONG_COMMAND, STEP } from "./commands.ts";
import { openOut } from "./page.ts";

export { settled, time };
export const LOOKS = ["en", "ko"].flatMap((language) =>
  ["light", "dark"].map((theme) => ({ language, theme })),
);

/** The time of the scenes is 14:31, and the step is worked on since 14:25. */
export const NOW = 41;
export const PASSED = FIRST;
export const FAILED = FIRST + 1;
export const NONE = FIRST + 2;
export const RUNNING = FIRST + 3;
/** One command in each state a picture is needed of, the newest runs. */
export const EACH = [
  commandOf({ id: PASSED, text: "npm run lint", at: time(36), state: "passed" }),
  commandOf({ id: FAILED, text: "npm test", at: time(37), state: "failed", kind: "check" }),
  commandOf({ id: NONE, text: "git status --short", at: time(38), state: "ended" }),
  commandOf({ id: RUNNING, text: LONG_COMMAND, at: time(39), state: "running" }),
];
export const WROTE = answersOf({
  [PASSED]: { text: "Checked 41 files in 312 ms. No fixes applied.\n", took: 1_400 },
  [FAILED]: { text: linesOf(2000), exit: 1, before: 1_200_000 },
  [NONE]: { text: null, exit: null, took: null },
  [RUNNING]: { text: "TAP version 13\nok 1 - reads the bank\n", exit: null, took: null },
});

/** The same with an output that is longer than its box and quick to measure. */
export const SHORTER = {
  ...WROTE,
  ...answersOf({ [FAILED]: { text: linesOf(60), exit: 1, before: 1_200_000 } }),
};

export const choose = (view, change) =>
  view.page.evaluate(async (change) => {
    (await window.harness.app.timeline()).useTimeline.getState().set(change);
  }, change);

/** The places, each with its scene and the element that holds the part. */
export const PLACES = {
  canvas: { scene: "lite-now", within: ".page-out", part: true },
  timeline: { scene: "pro-now", within: ".page-out", part: true },
  card: {
    scene: "lite-now",
    within: ".cv-pop",
    show: (view, step) =>
      view.page.evaluate(async (step) => {
        (await window.harness.app.canvas()).useCanvas.getState().set({ step });
      }, step),
  },
  tab: {
    scene: "pro-now",
    within: ".tl-right",
    show: (view, step) => choose(view, { step, right: "step" }),
  },
  page: {
    scene: "pro-now",
    within: ".tl-step",
    show: (view, step) => choose(view, { step, page: "step" }),
  },
};

/**
 * Opens a place with these commands at the step, and closes it again. `isShown` false: the scene as it
 * is, for a test that goes to the place itself.
 */
export async function withPlace(harness, name, options, run) {
  const { events = [], step = STEP, hash, isShown = true, ...more } = options;
  const { scene, within, part, show } = PLACES[name];
  const given = { scene, language: "en", answers: WROTE, ...more };
  const view = part ? await openOut(harness, { hash, ...given }) : await harness.open(given);
  try {
    if (events.length > 0) await view.happen(events);
    const place = view.page.locator(within);
    if (isShown) {
      await show?.(view, step);
      await place.waitFor();
    }
    await settled(view);
    await run({ view, page: view.page, place, out: place.locator(".out") });
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

export const row = (out, id) => out.locator(`[data-command="${id}"]`);
/** Unfolds what a command wrote, or folds it. */
export async function press(view, out, id) {
  await row(out, id).getByRole("button").first().click();
  await settled(view);
}
