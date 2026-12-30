// How the things of a paired computer look (docs/canvas-timeline.md section 15.1): every word can be
// read, also without colour while the computer is away, and a long name of a computer pushes nothing out
// of its place. The parts of the screens that name a conversation or a request, in both languages, light
// and dark.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure } from "../measure.ts";
import { openFar, STATES } from "./states.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** The states, and the part of the screen each is about. */
const PARTS = [
  ["canvas-away", ".cv-panel"],
  ["canvas-long", ".cv-panel"],
  ["canvas-there", ".cv-panel"],
  ["canvas-alone-long", ".cv-panel"],
  ["canvas-stopped-never", ".cv-panel"],
  ["canvas-step", ".cv-pop"],
  ["bar-away", ".cv-say"],
  ["bar-small", ".cv-say"],
  ["bar-menu-long", ".ui-menu"],
  ["time-away", ".tl-right"],
  ["time-long", ".tl-right"],
  ["time-stopped-away", ".tl-right"],
  ["talk-menu", ".ui-menu"],
  ["talk-away", ".tl-right"],
  ["time-page", ".tl-step-name"],
  ["wide-long", ".tl-wide-foot"],
  ["wide-there", ".tl-wide-foot"],
  ["wide-away", ".tl-wide-foot"],
  ["strip-away", ".tl-n-other"],
  ["ask", ".tl-ask-request"],
  ["proposed-small", ".ui-notice"],
];
const LOOKS = [
  { language: "en", theme: "light" },
  { language: "ko", theme: "dark" },
];

describe("a thing of a paired computer can be read", { concurrency: 2 }, () => {
  for (const [state, within] of PARTS)
    for (const look of LOOKS)
      test(`${state} (${look.language}, ${look.theme})`, async () => {
        const view = await openFar(harness, STATES[state], look);
        try {
          assert.ok((await view.page.locator(within).count()) > 0, `${within} is on the screen`);
          assert.deepEqual(await measure(view.page, { within, quiet: ":disabled" }), []);
          const wide = await view.page
            .locator(`:is(${within}) .where`)
            .evaluateAll((all) => all.filter((one) => one.clientWidth > 160).length);
          assert.equal(wide, 0);
        } finally {
          await view.close();
        }
      });
});
