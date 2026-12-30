// The timeline in a narrow window at a scene of the reference, and where its parts stand.
import type { Harness, OpenOptions, View } from "../harness.ts";
import { withBench } from "../bench/open.ts";

export type Page = View["page"];
export const HERE = "w-expense-cli";

/** The window of the reference, and the narrowest one there is. */
export const SIZES = { usual: { width: 424, height: 900 }, least: { width: 360, height: 900 } };

/**
 * After an earlier moment came, its cards answer nothing for 0.42 s, and what a screen asks of the host
 * comes a moment later.
 */
export const RESTS = 500;

/** Opens the scene, waits until it stands still, and asks that the page had nothing to complain about. */
export const withTime = (
  harness: Harness,
  { scene = "pro-list", size = SIZES.usual, ...options }: OpenOptions,
  run: (page: Page, view: View) => Promise<unknown>,
): Promise<void> =>
  withBench(harness, { scene, size, ...options }, async (view, page) => {
    await page.locator(".tl-n-line").waitFor();
    await page.waitForTimeout(RESTS);
    await run(page, view);
  });

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where all of these stand in the window. */
export const boxes = (page: Page, selector: string): Promise<Box[]> =>
  page.locator(selector).evaluateAll((all) =>
    all.map((one) => {
      const { x, y, width, height } = one.getBoundingClientRect();
      return { x, y, width, height };
    }),
  );
export const box = async (page: Page, selector: string): Promise<Box> => {
  const [first] = await boxes(page, selector);
  if (!first) throw new Error(`Nothing is ${selector}`);
  return first;
};

/** A piece by its step and its look. */
export const piece = (step: string, look = "work") =>
  `[data-piece][data-step="${step}"][data-look="${look}"]`;

/** What the person chose in the timeline. */
export const chosen = (page: Page) =>
  page.evaluate(async () => {
    const { useTimeline } = await window.harness.app!.timeline();
    const { at, page: view, step, request } = useTimeline.getState();
    return { at, view, step, request };
  });

/** The time on the line. */
export const timeOf = (page: Page): Promise<string> =>
  page.locator(".tl-n-line > span").innerText();

/** Waits for the next picture. */
export const drawn = (page: Page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
