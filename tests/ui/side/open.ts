// What the tests of the panel, of the card of a step and of the narrow window share.
import assert from "node:assert/strict";
import { ALL, standStill } from "../cards/open.ts";
import type { Harness, OpenOptions, View } from "../harness.ts";
import { openSide } from "./page.ts";

export { isFocused, PAUSE, sent, standStill } from "../cards/open.ts";

type Page = View["page"];
type Run = (view: View, page: Page) => Promise<unknown>;

async function run(view: View, what: Run): Promise<void> {
  try {
    await standStill(view.page);
    await what(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}

/** The panel and the card of a step beside a plain board (main.tsx). */
export const withSide = async (harness: Harness, options: OpenOptions, what: Run) =>
  run(await openSide(harness, { answers: ALL, ...options }), what);

/** The app itself. */
export const withApp = async (harness: Harness, options: OpenOptions, what: Run) =>
  run(await harness.open({ answers: ALL, ...options }), what);

/** Changes what the person chose on the canvas, as another part of the screen does. */
export const choose = (page: Page, change: object) =>
  page.evaluate((change) => (window as any).useCanvas.getState().set(change), change);
export const chosen = (page: Page, name: string) =>
  page.evaluate((name) => (window as any).useCanvas.getState()[name], name);

export const panel = (page: Page) => page.locator(".cv-panel");
export const handle = (page: Page) => page.locator(".cv-handle");
export const pop = (page: Page) => page.locator(".cv-pop");
export const block = (page: Page, step: string) => page.locator(`button[data-step="${step}"]`);
export const named = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });

/** The texts that went to the clipboard. */
export const copied = async (view: View) => (await view.acts("copy")).map(({ text }) => text);
