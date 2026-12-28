// More tracks than fit (docs/desktop.md section 12.5): the scroll bar of the theme says so without a
// move of the pointer. The browser of the other tests draws no bars, the window of the app does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { windows } from "./window.mjs";

const inWindow = windows({ bars: true });

/** How much the lightest and the darkest pixel of a picture differ. */
async function contrastIn(page, clip) {
  const png = (await page.screenshot({ clip })).toString("base64");
  const context = await page.context().browser().newContext();
  try {
    const lab = await context.newPage();
    return await lab.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = Object.assign(document.createElement("canvas"), {
        width: image.width,
        height: image.height,
      });
      const at = canvas.getContext("2d");
      at.drawImage(image, 0, 0);
      const { data: rgba } = at.getImageData(0, 0, image.width, image.height);
      const part = (value) =>
        value <= 10.31 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4;
      const lights = [];
      for (let i = 0; i < rgba.length; i += 4)
        lights.push(
          0.2126 * part(rgba[i]) + 0.7152 * part(rgba[i + 1]) + 0.0722 * part(rgba[i + 2]),
        );
      const [low, high] = [
        lights.reduce((a, b) => Math.min(a, b)),
        lights.reduce((a, b) => Math.max(a, b)),
      ];
      return (high + 0.05) / (low + 0.05);
    }, png);
  } finally {
    await context.close();
  }
}

for (const theme of ["light", "dark"])
  test(`more tracks below are told by a bar, ${theme}`, () =>
    inWindow({ address: "pro:ask", theme }, async (_view, page) => {
      await page.mouse.move(5, 5);
      const list = await page.locator(".timeline-list").evaluate((one) => {
        const { right, top, height } = one.getBoundingClientRect();
        return {
          ...{ right, top, height, bar: one.offsetWidth - one.clientWidth },
          more: one.scrollHeight - one.clientHeight,
        };
      });
      assert.ok(list.more > 0, "not all of them fit");
      assert.equal(list.bar, 10);
      const { right, top, height, bar } = list;
      const contrast = await contrastIn(page, { x: right - bar, y: top, width: bar, height });
      assert.ok(contrast >= 1.5, `the bar stands out by ${contrast.toFixed(2)}`);
    }));
