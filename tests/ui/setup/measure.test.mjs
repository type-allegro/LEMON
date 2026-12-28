// The states of chapter 14 that no draft draws, measured as the drawn ones are (docs/desktop.md 15.4
// and 20.3): contrast, small letters, text that is cut, covered or off the screen, and a name and a
// visible focus for every control.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness, sizeOf } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { UNDRAWN } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

// Each language and each theme once: letters are cut by a language, contrast is lost by a theme.
for (const look of [
  { language: "en", theme: "light" },
  { language: "ko", theme: "dark" },
])
  describe(`${look.language}, ${look.theme}`, { concurrency: 4 }, () => {
    for (const { name, draft, size = sizeOf(draft), open, before } of UNDRAWN)
      test(name, async () => {
        const view = await harness.open({ address: draft, size, ...look, ...open });
        try {
          await before?.(view);
          assert.deepEqual(await measure(view.page), []);
          assert.deepEqual(await measureControls(view.page), []);
          assert.deepEqual(view.problems, []);
        } finally {
          await view.close();
        }
      });
  });
