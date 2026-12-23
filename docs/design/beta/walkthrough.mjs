#!/usr/bin/env node
// Writes the images of the Get started walkthrough (docs/extension.md section 6.6) at twice their
// CSS size, from the mockup pages that docs/design/beta/render.mjs renders at device scale 1.
//   node docs/design/beta/walkthrough.mjs [--only=<step>]
// Each step opens screens/<screen>.html?theme=<t>&state=<s> at 1600x1000 with deviceScaleFactor 2
// and clips the bounding box of the elements the step shows (one selector list per step, padded),
// so a change to a mockup keeps the crop right. themes.css is the one render.mjs wrote: run
// render.mjs first when the themes change. Output: extension/media/walkthrough/<step>-<theme>.png.
// Needs Playwright's Chromium (npx playwright install chromium), like render.mjs.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "../../../extension/media/walkthrough");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
const THEMES = ["dark", "light", "hc"];
const SCALE = 2;

/**
 * `selectors` are the elements whose union is the crop (the first match of each); `pad` is the
 * margin around it in CSS pixels, `[left, top, right, bottom]`; `right` names an element whose
 * right edge ends the crop instead of the union's (a header whose buttons are not shown).
 */
const STEPS = [
  {
    // Connect your agents: the three agents of the first-run screen, each with its button.
    step: "connect",
    screen: "start",
    state: "first-run",
    selectors: ["ul.agents"],
    pad: [0, 0, 0, 0],
  },
  {
    // Open the session window: the header and the Now strip of the live session.
    step: "window",
    screen: "session",
    state: "live",
    selectors: [".sw-main .sess-head .mark", ".sw-main .sess-title", ".sw-main .now"],
    pad: [0, 0, 12, 0],
  },
  {
    // Start a task: the composer of a new task, down to its explanation.
    step: "task",
    screen: "session",
    state: "new-task",
    selectors: [".composer.new-task .textarea", ".composer.new-task .c-bottom .muted"],
    pad: [0, 0, 16, 10],
  },
  {
    // See the code flow: the entry node, the folder under it and the arrow between them.
    step: "map",
    screen: "map",
    state: "modules",
    selectors: ['[data-when="modules"] .node.entry', '[data-when="modules"] .node.editing'],
    pad: [16, 16, 16, 16],
  },
  {
    // Watch desktop: the connection section of the context rail.
    step: "desktop",
    screen: "remote",
    state: "connected",
    selectors: [".sw-rail section:has(.conn)"],
    pad: [0, 0, 0, 0],
  },
];

mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: SCALE,
});
let written = 0;
for (const s of STEPS.filter((x) => !only || x.step === only))
  for (const theme of THEMES) {
    const url = pathToFileURL(join(here, "screens", `${s.screen}.html`));
    url.search = new URLSearchParams({ theme, state: s.state }).toString();
    await page.goto(url.href);
    await page.evaluate(() => document.fonts.ready);
    const box = async (selector) => {
      const rect = await page.locator(selector).first().boundingBox();
      if (!rect) throw new Error(`${s.step}: no element for ${selector} on ${s.screen}.html`);
      return rect;
    };
    const rects = await Promise.all(s.selectors.map(box));
    let left = Math.min(...rects.map((r) => r.x));
    let top = Math.min(...rects.map((r) => r.y));
    let right = Math.max(...rects.map((r) => r.x + r.width));
    const bottom = Math.max(...rects.map((r) => r.y + r.height));
    if (s.right) {
      const edge = await box(s.right);
      right = edge.x + edge.width;
    }
    const [pl, pt, pr, pb] = s.pad;
    left = Math.floor(left - pl);
    top = Math.floor(top - pt);
    const clip = {
      x: left,
      y: top,
      width: Math.ceil(right + pr) - left,
      height: Math.ceil(bottom + pb) - top,
    };
    if (clip.width < 100 || clip.height < 40)
      throw new Error(`${s.step}-${theme}: the crop ${JSON.stringify(clip)} is too small`);
    const path = join(out, `${s.step}-${theme}.png`);
    await page.screenshot({ path, clip });
    written++;
    console.log(
      `${s.step}-${theme}.png ${clip.width * SCALE}x${clip.height * SCALE} (${clip.width}x${clip.height} CSS)`,
    );
  }
await browser.close();
console.log(`${written} walkthrough images written to ${out}`);
