// The tab `Conversation` in each of its states, in both languages, at the right and as the view of a
// narrow window: nothing is cut, covered or hard to read, and nothing in it is yellow.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { NARROW, openTalk, TABS, WIDE } from "./scenes.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** What is drawn in the colours that say that an agent waits for an answer. */
const yellows = (page) =>
  page.locator(".tl-talk").evaluate((talk) => {
    const probe = document.createElement("i");
    talk.append(probe);
    const colours = ["--yw", "--yl"].map((name) => {
      probe.style.color = `var(${name})`;
      return getComputedStyle(probe).color;
    });
    probe.remove();
    return [...talk.querySelectorAll("*")].flatMap((one) => {
      const { color, backgroundColor, fill, stroke } = getComputedStyle(one);
      const used = [color, backgroundColor, fill, stroke].filter((each) => colours.includes(each));
      return used.map((each) => `${one.tagName} ${each}`);
    });
  });

/** Elements of the tab that reach over an edge of the window. */
const outside = (page) =>
  page.locator(".tl-talk").evaluate((talk) =>
    [talk, ...talk.querySelectorAll("*")].flatMap((one) => {
      const { left, right, width } = one.getBoundingClientRect();
      return width > 0 && (left < 0 || right > window.innerWidth) ? [one.className] : [];
    }),
  );

const LOOKS = [
  { size: WIDE, language: "en", theme: "dark" },
  { size: WIDE, language: "ko", theme: "light" },
  { size: NARROW, language: "en", theme: "light" },
  { size: NARROW, language: "ko", theme: "dark" },
];

describe("the tab is whole", { concurrency: 4 }, () => {
  for (const at of Object.keys(TABS))
    test(at, async () => {
      for (const look of LOOKS) {
        const view = await openTalk(harness, { at, ...look });
        const of = `${look.size.width} ${look.language}`;
        try {
          const { page } = view;
          if (at !== "menu") {
            const within = look.size === NARROW ? ".tl" : ".tl-right";
            assert.deepEqual(await measure(page, { within, quiet: ":disabled" }), [], of);
            assert.deepEqual(await measureControls(page, { within }), [], of);
          }
          assert.deepEqual(await yellows(page), [], of);
          assert.deepEqual(await outside(page), [], of);
          assert.deepEqual(view.problems, []);
        } finally {
          await view.close();
        }
      }
    });
});
