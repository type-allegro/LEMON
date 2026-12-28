// Every moment of the map, measured (docs/desktop.md 15.4 and 20.3): contrast, small letters, text
// that is cut, covered or off the screen, and a name and a visible focus for every control.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { measure, measureControls } from "../measure.ts";
import { SHOTS } from "./table.ts";
import { until, windows } from "./window.mjs";

const inWindow = windows();
/** The tools and what is under them, or what stands there while there is no map. */
const OWN = { within: ".map, .map-still" };
/**
 * What the drafts dim or cut on purpose: what a file is not concerned by, the lines of a file that
 * is not there yet, and the rest of a long line of code.
 */
const QUIET = { ...OWN, quiet: "[data-dim] *, [data-ghost] *, .map-line *" };

const LOOKS = [
  { language: "en", theme: "light" },
  { language: "ko", theme: "dark" },
];
const MOMENTS = SHOTS.filter(({ name }) => name !== "codemap-tools" && name !== "codemap-menu");

/** Nothing on the page moves or is still to come. */
const rest = (page) =>
  until(
    async () => {
      const text = () => page.locator(OWN.within).first().innerText();
      const before = await text();
      await page.waitForTimeout(120);
      return before === (await text());
    },
    Boolean,
    "the map is at rest",
  );

async function measured({ draft, open, before }, options, act) {
  await inWindow({ address: draft, ...open, ...options }, async (view, page) => {
    await before?.(view);
    await act?.(view, page);
    await page.locator(OWN.within).first().waitFor();
    await rest(page);
    assert.deepEqual(await measure(page, QUIET), []);
    assert.deepEqual(await measureControls(page, OWN), []);
  });
}

for (const look of LOOKS)
  describe(`${look.language}, ${look.theme}`, { concurrency: 4 }, () => {
    for (const shot of MOMENTS) test(shot.name, () => measured(shot, look));
  });

describe("the sizes of the window", { concurrency: 4 }, () => {
  const SIZES = [
    { width: 480, height: 640 },
    { width: 760, height: 560 },
    { width: 1024, height: 700 },
    { width: 2560, height: 1440 },
  ];
  const toMap = (view) => view.pro("chooseTab", "map");
  for (const size of SIZES)
    for (const [i, look] of LOOKS.entries())
      test(`${size.width} x ${size.height}, ${look.language}`, () =>
        measured({ draft: i ? "pro:far" : "pro:ask" }, { size, ...look }, toMap));
});
