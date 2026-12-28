// Every screen of this part, measured (docs/desktop.md 15.4 and 20.3): contrast, small letters, text
// that is cut, covered or off the screen, and a name and a visible focus for every control.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { measure, measureControls } from "../measure.ts";
import { SHOTS } from "./table.ts";
import { agentWith, done, LIST, runsWith, windows } from "./window.mjs";

const inWindow = windows();
const LOOKS = [
  { language: "en", theme: "light" },
  { language: "ko", theme: "dark" },
];
const SIZES = [
  { width: 480, height: 640 },
  { width: 760, height: 560 },
  { width: 1440, height: 900 },
  { width: 2560, height: 1440 },
];
const SCREENS = [
  { name: "start-find", within: ".start-find" },
  { name: "start-task", within: ".start-task" },
  { name: "start-nogit", within: ".start-task" },
  { name: "start-two", within: ".start-compare" },
  { name: "start-work", within: ".start-work" },
];
const FAILED = {
  "coderun.list": done(
    runsWith(LIST, (run) => ({
      ...agentWith("a", {
        ...{ state: "failed", attempt: 3 },
        failure: { code: null, text: "The agent's program ended.", args: null },
      })(run),
      ...{ state: "blocked", block: "agentFailed" },
    })),
  ),
};

async function measured({ name, within }, options) {
  const { draft, before } = SHOTS.find((shot) => shot.name === name);
  await inWindow({ address: draft, ...options }, async (view, page) => {
    await before(view);
    assert.deepEqual(await measure(page, { within }), []);
    assert.deepEqual(await measureControls(page, { within }), []);
  });
}

for (const [i, size] of SIZES.entries())
  describe(`${size.width} x ${size.height}`, { concurrency: 5 }, () => {
    for (const [k, screen] of SCREENS.entries())
      test(screen.name, () => measured(screen, { size, ...LOOKS[(i + k) % 2] }));
  });

describe("each language in the other theme", { concurrency: 5 }, () => {
  for (const [k, screen] of SCREENS.entries())
    test(screen.name, () => measured(screen, LOOKS[(k + 1) % 2]));
  for (const look of LOOKS)
    test(`work that failed, ${look.language}`, () =>
      measured(SCREENS.at(-1), { answers: FAILED, ...look }));
  test("the finder at 200%", () =>
    measured(SCREENS[0], { size: { width: 1440, height: 900 }, zoom: 2 }));
});
