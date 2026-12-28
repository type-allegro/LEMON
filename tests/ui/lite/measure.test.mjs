// Every screen of Lite, measured (docs/desktop.md 15.4 and 20.3): contrast, small letters, text that
// is cut, covered or off the screen, and a name and a visible focus for every control.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { measure, measureControls } from "../measure.ts";
import { SHOTS } from "./table.ts";
import { rest, windows } from "./window.mjs";

const inWindow = windows();
/** The map, the list of the narrow window or the start. The cards beside it are measured with them. */
const OWN = { within: ".lite-map, .lite-narrow, .lite-start" };
/** What the drafts dim: a step that was dropped, and why. */
const QUIET = { ...OWN, quiet: ".lite-dropped *, .lite-reason-went *" };
const screen = (name) => SHOTS.find((shot) => shot.name === `lite-${name}`);

async function measured(name, options, act) {
  const { draft, open, before } = screen(name);
  await inWindow({ address: draft, ...open, ...options }, async (view, page) => {
    await before?.(view);
    await act?.(page);
    await rest(page);
    assert.deepEqual(await measure(page, QUIET), []);
    assert.deepEqual(await measureControls(page, OWN), []);
  });
}

// Each language and each theme once: letters are cut by a language, contrast is lost by a theme.
const LOOKS = [
  { language: "en", theme: "light" },
  { language: "ko", theme: "dark" },
];
const SCREENS = SHOTS.map(({ name }) => name.slice("lite-".length)).filter(
  // The open menu covers a part of the map: it is measured by itself below.
  (name) => !name.startsWith("at-") && name !== "projects",
);

for (const look of LOOKS)
  describe(`${look.language}, ${look.theme}`, { concurrency: 4 }, () => {
    for (const name of SCREENS) test(name, () => measured(name, look));

    const { draft, before } = screen("projects");
    test("projects, the map", () =>
      inWindow({ address: draft, ...look }, async (_view, page) => {
        await rest(page);
        assert.deepEqual(await measure(page, QUIET), []);
        assert.deepEqual(await measureControls(page, OWN), []);
      }));
    test("projects, the menu", () =>
      inWindow({ address: draft, ...look }, async (view, page) => {
        await before(view);
        assert.deepEqual(await measure(page, { within: ".ui-menu" }), []);
        assert.deepEqual(await measureControls(page, { within: ".ui-menu" }), []);
      }));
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
    for (const [i, name] of ["start", "ask", "done"].entries())
      test(`${name}, ${size.width} x ${size.height}`, () =>
        measured(name, { size, ...LOOKS[i % 2] }, (page) => page.keyboard.press("0")));

  // At 200% the window has half the pixels, as with the largest letters a person can set.
  for (const name of ["start", "run", "ask"])
    test(`${name} at 200%`, () => measured(name, { size: { width: 1440, height: 900 }, zoom: 2 }));
});
