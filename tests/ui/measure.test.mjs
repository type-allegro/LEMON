// Every part is read on the rendered pixels (docs/desktop.md section 15.3), and what measures it
// finds what was made wrong on purpose.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "./harness.ts";
import { measure, measureControls } from "./measure.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

describe("every part in every state can be read, reached and named", { concurrency: 4 }, () => {
  const WIDE = { width: 1500, height: 2600 };
  const NARROW = { width: 480, height: 5200 };
  for (const [address, theme, language, size] of [
    ["lite:ask", "light", "en", WIDE],
    ["lite:ask", "dark", "ko", WIDE],
    ["pro:ask", "dark", "en", WIDE],
    ["pro:ask", "light", "ko", WIDE],
    ["lite:ask", "light", "ko", NARROW],
    ["pro:ask", "dark", "en", NARROW],
  ])
    test(`${address}, ${theme}, ${language}, ${size.width} wide`, async () => {
      const view = await harness.open({ part: "*", address, theme, language, size });
      const off = ":disabled, .ui-choice:has(:disabled)";
      assert.deepEqual(await measure(view.page, { quiet: off }), []);
      assert.deepEqual(await measureControls(view.page), []);
      assert.deepEqual(view.problems, []);
      await view.close();
    });
});

describe("what is wrong is found", { concurrency: 4 }, () => {
  const inPage = async (body, run) => {
    const context = await harness.browser.newContext({ viewport: { width: 600, height: 400 } });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><style>body { margin: 20px; font: 14px/20px sans-serif; color: #111; background: #fff }
       button { outline-offset: 2px } button:focus-visible { outline: 2px solid #000 }</style>${body}`,
    );
    await run(page);
    await context.close();
  };
  const kinds = (findings) => findings.map(({ kind, what }) => `${kind}: ${what}`);

  for (const [fault, body, expected] of [
    ["nothing", `<p>Read</p><button>Press</button>`, []],
    ["a pale text", `<p style="color: #999">Pale</p>`, ["contrast: Pale"]],
    ["a text made faint", `<p style="opacity: .4">Faint</p>`, ["contrast: Faint"]],
    [
      "a pale text on a ground of its own",
      `<p style="background: #f2c230; color: #fff">Yellow</p>`,
      ["contrast: Yellow"],
    ],
    ["small letters", `<p style="font-size: 9px">Tiny</p>`, ["small: Tiny"]],
    [
      "a text that is cut",
      `<p style="width: 40px; overflow: hidden; white-space: nowrap">Longer than its box</p>`,
      ["cut: Longer than its box"],
    ],
    [
      "a text that is cut away whole",
      `<div style="width: 60px; overflow: hidden; white-space: nowrap"><p style="margin-left: 80px">Gone</p></div>`,
      ["cut: Gone"],
    ],
    [
      "a covered text",
      `<p>Below</p><div style="position: absolute; inset: 0; background: #fff"></div>`,
      ["covered: Below"],
    ],
    [
      "a text over another",
      `<p style="margin: 0; line-height: 16px">First</p><p style="margin: -6px 0 0; line-height: 16px">Second</p>`,
      ["overlap: First"],
    ],
    [
      "a text outside the window",
      `<p style="position: absolute; left: 580px; white-space: nowrap">Out of the window</p>`,
      ["offscreen: Out of the window", "wide: page"],
    ],
  ])
    test(fault, () =>
      inPage(body, async (page) => assert.deepEqual(kinds(await measure(page)), expected)),
    );

  test("a text that ends with dots and says the whole of it is not cut", () =>
    inPage(
      `<p style="width: 60px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis" data-tip-cut>
       Longer than its box</p>`,
      async (page) => assert.deepEqual(await measure(page), []),
    ));

  test("a control without a name, and one whose focus is not seen", () =>
    inPage(
      `<button>Press</button><button></button><button style="outline: none">Unseen</button>`,
      async (page) => {
        const found = await measureControls(page);
        assert.deepEqual(
          found.map(({ kind }) => kind),
          ["nameless", "focus"],
        );
        assert.match(found[1].what, /Unseen/);
      },
    ));
});
