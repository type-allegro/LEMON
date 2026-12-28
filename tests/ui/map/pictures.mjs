// Draws layouts with plain boxes on the page beside this file.
import { mkdirSync } from "node:fs";

const PAGE = new URL("page.html", import.meta.url);
export const FOLDER = new URL("../../../out/map/", import.meta.url);

/** Draws each `{ name, map, names, width, height, address }` to `out/map/<name>.png`. */
export async function pictures(browser, list) {
  mkdirSync(FOLDER, { recursive: true });
  const errors = [];
  await Promise.all(
    list.map(async ({ name, ...drawing }) => {
      const wide = drawing.address ? 2880 : drawing.width;
      const page = await browser.newPage({
        viewport: { width: wide, height: drawing.height + 39 },
      });
      page.on("pageerror", (error) => errors.push(name + ": " + error.message));
      await page.goto(PAGE.href);
      await page.evaluate((all) => window.show(all), drawing);
      await page.evaluate(() => document.fonts.ready);
      const path = new URL(name + ".png", FOLDER);
      await page.screenshot({ path: path.pathname.replace(/^\/(\w:)/, "$1") });
      await page.close();
    }),
  );
  return errors;
}
