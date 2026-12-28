// A change of the language changes every word at once, also in parts that keep their last drawing
// (docs/desktop.md sections 15.1 and 17): after it a window says what one says that was opened in the
// other language. The content of the project stays as it is.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { TABLE } from "../table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** The whole windows of Pro, each with what the person did in it. */
const STATES = TABLE.filter(({ draft, piece }) => draft.startsWith("pro:") && !piece);

/**
 * Everything a person reads or hears, in the order of the page. What the person typed is theirs, and
 * what was announced has been said.
 */
const wordsOf = (page) =>
  page.evaluate(() => {
    const words = [];
    const walk = document.createTreeWalker(document.body, 5);
    for (let at = walk.currentNode; at; at = walk.nextNode()) {
      if (at.nodeType === 3) {
        if (
          at.data.trim() !== "" &&
          !at.parentElement.closest("script, style, textarea, .ui-unseen[aria-live]")
        )
          words.push(at.data);
      } else
        for (const name of ["aria-label", "aria-valuetext", "placeholder", "title", "data-tip"])
          if (at.getAttribute(name)) words.push(`${name}: ${at.getAttribute(name)}`);
    }
    return words;
  });
/** The words when nothing comes any more. */
const still = async (page) => {
  let last = "";
  for (let i = 0; i < 40; i++) {
    const words = await wordsOf(page);
    if (JSON.stringify(words) === last) return words;
    last = JSON.stringify(words);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return JSON.parse(last);
};
/** What one of the two says and the other does not. */
const only = (words, others) => {
  const left = new Map();
  for (const word of others) left.set(word, (left.get(word) ?? 0) + 1);
  return words.filter((word) => {
    const count = left.get(word) ?? 0;
    left.set(word, count - 1);
    return count <= 0;
  });
};

describe("a change of the language", { concurrency: 4 }, () => {
  for (const { name, draft, address = draft, open, before: act } of STATES)
    test(name, async () => {
      const opened = async (language) => {
        const view = await harness.open({ address, ...open, language, content: "en" });
        await act?.(view);
        return view;
      };
      const views = { en: await opened("en"), ko: await opened("ko") };
      try {
        const said = { en: await still(views.en.page), ko: await still(views.ko.page) };
        for (const [from, to] of [
          ["en", "ko"],
          ["ko", "en"],
        ]) {
          const { page, send } = views[from];
          await send({ type: "look", language: to, dark: true });
          await page.waitForFunction((to) => document.documentElement.lang === to, to);
          const now = await still(page);
          assert.deepEqual(only(now, said[to]), [], `${from} to ${to}`);
          assert.deepEqual(only(said[to], now), [], `missing, ${from} to ${to}`);
        }
      } finally {
        await views.en.close();
        await views.ko.close();
      }
    });
});
