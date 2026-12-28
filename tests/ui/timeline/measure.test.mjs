// The timeline and the list of events, measured (docs/desktop.md 15.4 and 20.3): contrast, small
// letters, text that is cut, covered or off the screen, and a name and a visible focus for every
// control.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { measure, measureControls } from "../measure.ts";
import { SHOTS } from "./table.ts";
import { windows } from "./window.mjs";

const inWindow = windows();
const OWN = { within: ".timeline" };
const names = SHOTS.map(({ name }) => name.slice("timeline-".length));

async function measured(name, options) {
  const { draft, open, before } = SHOTS.find((shot) => shot.name === `timeline-${name}`);
  await inWindow({ address: draft, ...open, ...options }, async (view, page) => {
    await before?.(view);
    await page.mouse.move(2, 2);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    assert.deepEqual(await measure(page, OWN), []);
    assert.deepEqual(await measureControls(page, OWN), []);
  });
}

// Each language and each theme once: letters are cut by a language, contrast is lost by a theme.
const LOOKS = [
  { language: "en", theme: "light" },
  { language: "ko", theme: "dark" },
];
for (const look of LOOKS)
  describe(`${look.language}, ${look.theme}`, { concurrency: 4 }, () => {
    for (const name of names) test(name, () => measured(name, look));
  });

describe("the sizes of the window", { concurrency: 4 }, () => {
  const SIZES = [
    { width: 480, height: 640 },
    { width: 760, height: 560 },
    { width: 1024, height: 700 },
    { width: 1920, height: 1080 },
    { width: 2560, height: 1440 },
  ];
  for (const size of SIZES)
    for (const [i, name] of ["ask", "rewind", "events"].entries())
      test(`${name}, ${size.width} x ${size.height}`, () =>
        measured(name, { size, ...LOOKS[i % 2] }));
  // At 200% the window has half the pixels, as with the largest letters a person can set.
  for (const [i, name] of ["ask", "rewind", "events"].entries())
    test(`${name} at 200%`, () =>
      measured(name, { size: { width: 1440, height: 900 }, zoom: 2, ...LOOKS[i % 2] }));
  // There the panel has room for its bar alone, and nothing below it takes the focus.
  for (const name of ["ask", "events"])
    test(`${name}, the smallest window at 200%`, () =>
      measured(name, { size: { width: 480, height: 640 }, zoom: 2 }));
  // The least height a person can give the panel.
  for (const name of ["ask", "events"])
    test(`${name}, the lowest panel`, () =>
      measured(name, { settings: { panels: { timeline: 96 } } }));
});
