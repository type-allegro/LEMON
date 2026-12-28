// Every state of the requests measured as the drafts are (docs/desktop.md section 15.3), in both
// languages and both themes: contrast, letters that are cut or covered, names and the focus.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { openAsks } from "./page.ts";
import {
  asideAway,
  asideBoth,
  asideChoices,
  asideWords,
  dangerous,
  resultBlocked,
  resultFirst,
} from "./states.ts";
import { PREVIEW, SHOTS } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const LOOKS = [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
];
const REFUSED = { "approval.decide": { error: { message: "It was answered already." } } };
/** What no draft shows, in both sizes. */
const OTHERS = {
  refused: { answers: REFUSED },
  "a result": { change: resultFirst, answers: PREVIEW },
  "a result that is blocked": { change: resultBlocked },
  // Only a workbench has the dialog.
  "a result with a dialog": { change: resultFirst, hash: "#dialog", modes: ["pro"] },
  "a dangerous command": { change: dangerous },
  "a question with choices that Codex goes on without": { change: asideChoices },
  "a question without choices": { change: asideWords },
  "two questions that Codex goes on without": { change: asideBoth },
  "a question that only the terminal has": { change: asideAway },
};
const expectGood = async (page, within) => {
  assert.deepEqual(await measure(page, { within }), []);
  assert.deepEqual(await measureControls(page, { within }), []);
};

for (const [language, theme] of LOOKS)
  describe(`${language}, ${theme}`, { concurrency: 4 }, () => {
    for (const { name, draft, open, before: prepare, of } of SHOTS)
      test(name, async () => {
        const view = await harness.open({ address: draft, language, theme, ...open });
        try {
          await prepare(view);
          await expectGood(view.page, of);
        } finally {
          await view.close();
        }
      });
    for (const [what, { modes = ["lite", "pro"], ...options }] of Object.entries(OTHERS))
      for (const mode of modes)
        test(`${what} (${mode})`, async () => {
          const view = await openAsks(harness, {
            address: `${mode}:ask`,
            language,
            theme,
            ...options,
          });
          try {
            if (what === "refused") {
              await view.page.locator(".asks-foot button").first().click();
              await view.page.getByRole("alert").waitFor();
            }
            await expectGood(view.page, ".page-side");
          } finally {
            await view.close();
          }
        });
  });
