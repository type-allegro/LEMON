// Whether this computer draws at the pace of the screen. The tests that limit the time between two
// pictures or the time of a movement (docs/desktop.md 11.6 and 17) measure the product on a computer
// that does. A virtual machine without a graphics card does not: its pictures of an empty page come
// 33 to 117 ms apart, and such a test would measure that computer.
import { chromium } from "playwright";
import { WINDOW } from "./harness.ts";

const PICTURES = 60;
/** One and a half times the 16.7 ms between two pictures at 60 a second. */
const MOST_MS = 25;

/** Runs in the page: the time within which 95 of 100 pictures came. */
async function pace(pictures: number): Promise<number> {
  const picture = () => new Promise<number>(requestAnimationFrame);
  const gaps: number[] = [];
  await picture();
  let last = await picture();
  for (let i = 0; i < pictures; i++) {
    const now = await picture();
    gaps.push(now - last);
    last = now;
  }
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length * 0.95)]!;
}

/** The best of three rounds with an empty page: another program can hold up one of them. */
async function measured(): Promise<number> {
  const browser = await chromium.launch();
  try {
    let best = Infinity;
    for (let round = 0; round < 3 && best > MOST_MS; round++) {
      const page = await browser.newPage({ viewport: WINDOW });
      await page.setContent("<!doctype html><title>pace</title>");
      best = Math.min(best, await page.evaluate(pace, PICTURES));
      await page.close();
    }
    return best;
  } finally {
    await browser.close();
  }
}

const best = await measured();
/**
 * False on a computer that draws at the pace of the screen. On another one it is what a test says
 * that is left out there: as the `skip` of a test, or with `t.skip` at the place where only the
 * time is still to be looked at.
 */
export const slowScreen: string | false =
  best <= MOST_MS
    ? false
    : `this computer does not draw at the pace of the screen: 95 of 100 pictures of an empty page came within ${Math.round(best)} ms, and the limit for that is ${MOST_MS} ms`;
