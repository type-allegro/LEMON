// The bar and the notices, read on the rendered pixels in both modes, themes and languages, in a
// small window, at the double size of the interface and with long names (docs/desktop.md 15.3, 15.4).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "./harness.ts";
import { measure, measureControls } from "./measure.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const LONG =
  "a-project-with-a-name-of-eighty-characters-which-no-one-would-type-but-someone-has-it";
const SIZES = [
  { size: { width: 1440, height: 900 } },
  { size: { width: 1180, height: 700 } },
  { size: { width: 960, height: 600 } },
  { size: { width: 480, height: 640 } },
  { size: { width: 1440, height: 900 }, zoom: 2 },
  { size: { width: 480, height: 640 }, zoom: 2 },
];

describe("the window can be read", { concurrency: 6 }, () => {
  for (const address of ["lite:ask", "pro:ask", "setup:mode:pro"])
    for (const theme of ["light", "dark"])
      for (const { size, zoom = 1 } of SIZES) {
        // Both languages at every size, without doubling the pictures.
        const language = (theme === "dark") === (zoom === 1) ? "ko" : "en";
        const name = `${address}, ${theme}, ${language}, ${size.width} × ${size.height}, ${zoom * 100}%`;
        test(name, async () => {
          const change = ({ state }) => {
            for (const one of state.projects) Object.assign(one, { name: LONG, branch: LONG });
          };
          const host = { state: "failed", reason: "newerHost" };
          const view = await harness.open({ address, theme, language, size, zoom, change, host });
          assert.deepEqual(await measure(view.page, { quiet: ":disabled" }), []);
          await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
          await view.page.locator(".window[data-host=ready]").waitFor();
          assert.deepEqual(await measure(view.page, { quiet: ":disabled" }), []);
          assert.deepEqual(await measureControls(view.page), []);
          if (!address.startsWith("setup")) {
            await view.page.locator(".ui-pull").first().click();
            await view.page.getByRole("menu").waitFor();
            const found = await measure(view.page, {
              within: "[role=menu]",
              quiet: "[data-disabled]",
            });
            assert.deepEqual(found, []);
          }
          assert.deepEqual(view.problems, []);
          await view.close();
        });
      }
});
