// The large timeline at the scenes of the reference, in both languages, both themes and the widths at
// which it changes (SPEC.md 8.3 and 12): no error of the page, no text that is cut, covered or hard to
// read, no line and no card over what stands above the board, and the small picture where it has room.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { pass } from "../bench/open.ts";
import { isKnown, QUIET } from "../bench/words.ts";
import { assertClear, boxes, withWide } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const LOOKS = [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
];
/** The scene of the reference at every width at which something changes, the others at two of them. */
const SCENES = {
  wide: [1440, 1180, 960, 860],
  ...Object.fromEntries(
    ["call", "change", "rewind", "danger", "end", "ended", "offline"].map((scene) => [
      scene,
      [1440, 960],
    ]),
  ),
};
const HEIGHT = 900;

/**
 * The label of the end lets a press through to the board (board.css), and the measure asks the page
 * what lies at a place by the way of a press. With this it finds the label where nothing covers it.
 */
const PRESSED = ".tl-done span { pointer-events: auto; }";

async function look(page, { scene, width, theme }) {
  const found = await measure(page, { within: ".tl-wide", quiet: QUIET });
  assert.deepEqual(
    found.filter((one) => !isKnown(one, theme)),
    [],
    `at ${width}`,
  );
  await assertClear(page);

  // The small picture needs 260 px between the percentage and the cards.
  const cards = await boxes(page, ".tl-wide-asks > *, .tl-wide-asks .cd-card");
  const room = Math.min(width - 24, ...cards.map(({ x }) => x)) - 302;
  const small = await boxes(page, ".tl-wide-over .tl-over");
  assert.equal(small.length, scene !== "call" && room > 260 ? 1 : 0, `${room} at ${width}`);
}

describe("the large timeline", { concurrency: 6 }, () => {
  for (const [scene, widths] of Object.entries(SCENES))
    for (const [language, theme] of LOOKS)
      test(`pro-${scene}, ${language}, ${theme}`, () =>
        withWide(
          harness,
          {
            ...{ scene: `pro-${scene}`, language, theme },
            size: { width: widths[0], height: HEIGHT },
          },
          async (_, page) => {
            await page.addStyleTag({ content: PRESSED });
            for (const width of widths) {
              await page.setViewportSize({ width, height: HEIGHT });
              await pass(page, 200);
              await look(page, { scene, width, theme });
            }
            // The names are those of a language and the rings those of a theme: two looks have them all.
            if ((language === "en") === (theme === "light"))
              assert.deepEqual(await measureControls(page, { within: ".tl-wide" }), []);
          },
        ));
});
