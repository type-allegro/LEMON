// The requests with the scroll bars that the window of the app draws, and the browser of the other tests
// does not (docs/desktop.md section 15.3). With a larger interface the panel and the card in it can both
// have one, and what stands at the right of a card must be under neither.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure } from "../measure.ts";

let harness;
before(async () => (harness = await openHarness({ bars: true })));
after(() => harness.close());

describe("with scroll bars", { concurrency: 4 }, () => {
  for (const mode of ["lite", "pro"])
    for (const language of ["en", "ko"])
      for (const zoom of [1, 2])
        test(`nothing of a card is cut (${mode}, ${language}, ${zoom * 100}%)`, async () => {
          const size = { width: 1440, height: 900 };
          const view = await harness.open({ address: `${mode}:ask`, language, size, zoom });
          try {
            await view.page.locator(".asks-card").first().waitFor();
            assert.deepEqual(await measure(view.page, { within: ".asks" }), []);
            assert.deepEqual(view.problems, []);
          } finally {
            await view.close();
          }
        });
});
