// The moment in which no button and no key answers a card that just came or changed its place
// (ui/cards/use.ts), and the wait until it is over.
import type { Page } from "playwright";

/** Longer than the 0.42 s in which nothing counts. */
const STILL = 480;

/**
 * Waits until the cards stood still, by the clock of the page. They count the time there, and a page
 * that was held up for a moment is behind the clock of the test: a key that the test pressed after
 * its own 0.48 s came before the cards took it.
 */
export const standStill = (page: Page): Promise<void> =>
  page.evaluate((ms) => new Promise<void>((done) => setTimeout(done, ms)), STILL);
