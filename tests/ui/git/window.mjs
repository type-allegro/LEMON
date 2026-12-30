// What the tests of the four parts share: a window for each test, a part of it by its state, and what
// is measured in every state.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { settled } from "../canvas/window.mjs";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { openGit } from "./page.ts";
import { pause, STATES } from "./states.ts";

export { settled };

/** A window for each test, closed when it is over. Nothing in it may fail unheard. */
export function windows() {
  let harness;
  before(async () => (harness = await openHarness()));
  after(() => harness.close());
  return async (states, options, use) => {
    const view = await openGit(harness, states, options);
    try {
      await use(view, view.page);
      assert.deepEqual(view.problems, []);
    } finally {
      await view.close();
    }
  };
}

/** The part of a state. */
export const part = (page, state) => page.locator(`[data-piece="${state}"] > div`);
/** What stands there, line by line, without the spaces of the layout. */
export const linesOf = (locator) =>
  locator.evaluate((box) => {
    let all = box.innerText;
    // The words and the name of such a line are boxes beside each other.
    for (const line of box.querySelectorAll(".git-line"))
      all = all.replace(line.innerText, line.textContent);
    return all
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  });
/** The names of the buttons, in their order. */
export const buttonsOf = (locator) =>
  locator.getByRole("button").evaluateAll((all) =>
    all.map((one) =>
      [...one.childNodes]
        .filter(({ nodeName }) => nodeName !== "KBD")
        .map((node) => node.textContent)
        .join(""),
    ),
  );
/** What went to a method, without the change it goes under. */
export const sent = async (view, method) =>
  (await view.calls(method)).map(({ change, ...params }) => {
    assert.match(String(change), /^[0-9a-f-]{36}$/);
    return params;
  });
/** What has the focus, by the text it has or its name. */
export const focused = (page) =>
  page.evaluate(() => {
    const now = document.activeElement;
    return now?.getAttribute("aria-label") ?? now?.textContent ?? "";
  });
/** What the window told a screen reader last. */
export const told = (page, text) =>
  page.locator(".ui-unseen[aria-live]").getByText(text).waitFor({ state: "attached" });
/**
 * Keeps all that the window tells a screen reader from now on. A sentence stands there for a second
 * only, and a busy computer can look later than that. The answer waits until a sentence was told.
 */
export async function listen(page) {
  await page.evaluate(() => {
    const told = (window.toldSoFar = []);
    const note = () => {
      for (const one of document.querySelectorAll(".ui-unseen[aria-live]"))
        if (one.textContent && told.at(-1) !== one.textContent) told.push(one.textContent);
    };
    new MutationObserver(note).observe(document.body, {
      ...{ subtree: true, childList: true, characterData: true },
    });
  });
  return (text) => page.waitForFunction((one) => window.toldSoFar.includes(one), text);
}

/** Everything that reaches over the edge of its card, or is cut there without an ellipsis. */
const outOf = (page) =>
  page.locator("[data-piece]").evaluateAll((all) =>
    all.flatMap((piece) => {
      const { left, right } = piece.firstElementChild.getBoundingClientRect();
      return (
        [...piece.querySelectorAll("*")]
          .filter((one) => {
            const box = one.getBoundingClientRect();
            return box.width > 0 && (box.left < left - 3 || box.right > right + 3);
          })
          // A name that is cut has its whole width inside of the box that cuts it.
          .filter((one) => !one.parentElement.closest("[data-tip-cut]"))
          .map((one) => `${piece.dataset.piece}: ${one.className || one.nodeName}`)
      );
    }),
  );

/**
 * Every state of a part in both looks, both languages, light and dark, as narrow as it gets: its words,
 * its contrast, its controls, and that nothing is cut or over something else. `height`: what the states
 * need to stand in the window together.
 */
export function inEveryState(open, name, words, height = 2400) {
  const states = Object.keys(STATES).filter((state) => state.split("-")[0] === name);
  for (const look of ["canvas", "timeline"])
    for (const language of ["en", "ko"])
      for (const theme of ["light", "dark"])
        test(`${look}, ${language}, ${theme}`, () => {
          const size = { width: 1300, height };
          const options = { look, language, theme, size, width: 280 };
          return open(states, options, async (view, page) => {
            await settled(view);
            for (const state of states) {
              await STATES[state].act?.(part(page, state));
              if (state === "checks-saved")
                assert.deepEqual(await linesOf(part(page, state)), words[language][state]);
              await pause(page);
            }
            await settled(view);
            for (const [state, lines] of Object.entries(words[language]))
              if (state !== "checks-saved")
                assert.deepEqual(await linesOf(part(page, state)), lines, state);
            assert.deepEqual(await outOf(page), []);
            const quiet = ":disabled, [aria-busy], .ui-choice:has(:disabled)";
            assert.deepEqual(await measure(page, { within: ".page-git", quiet }), []);
            assert.deepEqual(await measureControls(page, { within: ".page-git" }), []);
          });
        });
}
