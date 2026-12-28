// What the tests of the changes share: a window with the tab open, and the lines in it.
import assert from "node:assert/strict";
import { after, before } from "node:test";
import { openHarness } from "../harness.ts";

export const PRESS_MS = 750;
export const coded = (text, code = "") => ({ code, args: {}, text });

/** One browser for the tests of a file. A window has to end without an error. */
export function windows() {
  let harness;
  before(async () => (harness = await openHarness()));
  after(() => harness.close());
  return async (options, run) => {
    const view = await harness.open({ address: "pro:changes", ...options });
    try {
      await run(view, view.page);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };
}

/** The tab with a set, once its lines are there. */
export async function openSet(view, ...choice) {
  await view.pro("openChanges", ...choice);
  await view.page.locator(".code-view .ui-diff-line").first().waitFor();
}

export const sets = (page) => page.getByRole("list", { name: /^Changes (today|until)/ });
export const lines = (page) => page.locator(".code-view");
export const heads = (page) => page.locator(".code-view .code-head");
export const headsOf = async (page) =>
  (await heads(page).allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
export const dialog = (page) => page.getByRole("dialog");
export const button = (where, name) => where.getByRole("button", { name, exact: true });
/** What the parts for a screen reader said since the window opened. */
export const said = (page) => page.locator("[aria-live=polite]").first().innerText();

/** A file of a scope, as the host lists it. */
export const file = (path, more = {}) => ({
  path,
  tree: "",
  status: "modified",
  added: 1,
  removed: 1,
  base: 1,
  head: 2,
  edits: [],
  verification: { then: "none", now: "none", text: coded("") },
  confidence: { level: "exact", percent: null, reason: coded("") },
  revertable: true,
  ...more,
});
export const listOf = (...files) => ({
  result: { files, groups: [], totals: { files: files.length, added: 0, removed: 0 } },
});
/** The texts of whatever file is asked for. */
export const textOf = (path, baseText, headText, more = {}) => ({
  result: { ...file(path, more), baseText, headText },
});
