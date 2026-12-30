// The large timeline at a scene of the reference, and where its parts stand on the page.
import assert from "node:assert/strict";
import type { Harness, View } from "../harness.ts";
import { pass, settled, withBench, type BenchOptions, type Page } from "../bench/open.ts";
import type { useTimeline } from "../../../ui/timeline/state.ts";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type Spot = readonly [number, number];

/** The cards can be answered when they stood still for a moment (ui/cards). */
const STILL = 500;

type Chosen = ReturnType<(typeof useTimeline)["getState"]>;

/** Sets what the person chose in the timeline, as another part of the window does. */
export async function choose(page: Page, change: Partial<Chosen>): Promise<void> {
  await page.evaluate(async (change) => {
    const { useTimeline } = await window.harness.app!.timeline();
    useTimeline.getState().set(change);
  }, change);
}

export const chosen = <K extends keyof Chosen>(page: Page, key: K): Promise<Chosen[K]> =>
  page.evaluate(async (key) => {
    const { useTimeline } = await window.harness.app!.timeline();
    return useTimeline.getState()[key as K];
  }, key as string);

/** Opens the workbench, makes its timeline large, and looks for problems of the page at the end. */
export const withWide = (
  harness: Harness,
  options: BenchOptions,
  run: (view: View, page: Page) => Promise<unknown>,
): Promise<void> =>
  withBench(harness, options, async (view, page) => {
    await choose(page, { wide: true });
    await page.locator(".tl-wide-board .tl-line").waitFor();
    await settled(view);
    await pass(page, STILL);
    await run(view, page);
  });

/** The boxes of all elements of a selector that are drawn. */
export const boxes = (page: Page, selector: string): Promise<Box[]> =>
  page.locator(selector).evaluateAll((found) =>
    found
      .map((one) => one.getBoundingClientRect())
      .filter(({ width, height }) => width > 0 && height > 0)
      .map(({ x, y, width, height }) => ({ x, y, width, height })),
  );

/** The letters of an element: a row of text is wider than what stands in it. */
export const letters = (page: Page, selector: string): Promise<Box[]> =>
  page.locator(selector).evaluateAll((found) =>
    found.flatMap((one) => {
      const boxes: { x: number; y: number; width: number; height: number }[] = [];
      const walk = document.createTreeWalker(one, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        if (!node.nodeValue?.trim() || node.parentElement?.closest(".ui-unseen")) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const { x, y, width, height } of range.getClientRects())
          boxes.push({ x, y, width, height });
      }
      return boxes;
    }),
  );

export interface Stem {
  about: string;
  /** The line in steps of two pixels, from the card on, in the pixels of the page. */
  spots: Spot[];
  isGrey: boolean;
}

export const stems = (page: Page): Promise<Stem[]> =>
  page.locator("[data-stem]").evaluateAll((found) =>
    found.map((one) => {
      const path = one.querySelector("path")!;
      const at = path.getScreenCTM()!;
      const long = path.getTotalLength();
      const spots = Array.from({ length: Math.ceil(long / 2) + 1 }, (_, i) => {
        const { x, y } = path.getPointAtLength(Math.min(long, i * 2)).matrixTransform(at);
        return [x, y] as const;
      });
      return {
        about: (one as SVGElement).dataset.stem!,
        spots,
        isGrey: one.classList.contains("tl-wide-stem-grey"),
      };
    }),
  );

export const isIn = ([x, y]: Spot, box: Box, slack = 0): boolean =>
  x > box.x - slack &&
  x < box.x + box.width + slack &&
  y > box.y - slack &&
  y < box.y + box.height + slack;

const said = ({ x, y, width, height }: Box) =>
  [x, y, width, height].map((one) => Math.round(one)).join(" ");

/** No line runs through the percentage, the small picture or the end, and none through a card. */
export async function assertClear(page: Page): Promise<void> {
  const lines = await stems(page);
  const texts = await letters(page, ".tl-wide-percent, .tl-wide-end");
  const cards = await boxes(page, ".tl-wide-asks .cd-card, .tl-wide-asks > .tl-chg");
  const kept = [...texts, ...(await boxes(page, ".tl-wide-over .tl-over"))];
  for (const { about, spots } of lines) {
    for (const box of kept)
      assert.ok(!spots.some((spot) => isIn(spot, box)), `${about} crosses ${said(box)}`);
    // Its first point lies on the edge of its card.
    for (const box of cards)
      assert.ok(!spots.some((spot) => isIn(spot, box, -1)), `${about} is under ${said(box)}`);
  }
  // Neither do the cards cover what stands at the left, nor the times of the scale.
  const under = [...kept, ...(await letters(page, ".tl-wide-board .tl-clock"))];
  for (const card of cards)
    for (const box of under) {
      const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
      const isApart =
        Math.abs(cx - card.x - card.width / 2) >= (box.width + card.width) / 2 - 0.5 ||
        Math.abs(cy - card.y - card.height / 2) >= (box.height + card.height) / 2 - 0.5;
      assert.ok(isApart, `The card ${said(card)} covers ${said(box)}`);
    }
}
