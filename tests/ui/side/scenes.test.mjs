// The scenes of the reference in the app, in both languages and both kinds of brightness: what stands
// beside the canvas, and the list of the narrow window, without a word cut or covered, readable and
// with a name for every button (docs/design/canvas-timeline/SPEC.md chapters 7.2, 11, 12 and 14).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { withApp } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** What the head of the panel says, and the headings below it. */
const SCENES = {
  "lite-now": { ko: ["답 대기 중인 일", "2"], en: ["Waiting for you", "2"] },
  "lite-change": { ko: ["변경된 계획"], en: ["Changed plan"] },
  "lite-call": { ko: ["답 대기 중인 일", "1"], en: ["Waiting for you", "1"] },
  "lite-danger": { ko: ["답 대기 중인 일", "1"], en: ["Waiting for you", "1"] },
  "lite-ended": { ko: ["중지된 작업"], en: ["Stopped work"] },
  "lite-offline": { ko: ["답 대기 중인 일", "2"], en: ["Waiting for you", "2"] },
  "lite-end": { ko: ["다른 프로젝트", "1"], en: ["Other projects", "1"] },
  "lite-list": { ko: ["답 대기 중인 일", "1 / 2"], en: ["Waiting for you", "1 / 2"] },
};

for (const language of ["ko", "en"])
  for (const theme of ["light", "dark"])
    describe(`${language}, ${theme}`, { concurrency: 4 }, () => {
      for (const [scene, head] of Object.entries(SCENES))
        test(scene, () =>
          withApp(harness, { scene, language, theme }, async (view, page) => {
            const said = await page.locator(".cv-head > :is(h2, .cv-count)").allInnerTexts();
            assert.deepEqual(said, head[language]);
            const isNarrow = scene === "lite-list";
            // The sheet and its handle lie over the list, which scrolls: a window with room for all of it
            // shows what is under them.
            for (const within of isNarrow ? [".cv-sheet", ".cv-list"] : [".cv-panel"]) {
              if (within === ".cv-list") {
                await page.locator(".cv-grab").click();
                await page.locator(".cv-handle-low").waitFor();
                await page.setViewportSize({ width: 424, height: 1400 });
              }
              const quiet = ":disabled, .cv-row[data-look='dropped'], [data-kind='dropped'] b";
              assert.deepEqual(await measure(page, { within, quiet }), []);
              assert.deepEqual(await measureControls(page, { within }), []);
            }
          }),
        );
    });
