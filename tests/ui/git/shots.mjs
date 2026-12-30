#!/usr/bin/env node
// Every state of the parts of git as a picture, in both looks, both languages, light and dark, 280 px
// and 560 px wide: `<look>-<language>-<theme>-<width>/<state>.png`, and `all-<part>.png` with all of
// a part side by side.
//   node tests/ui/git/shots.mjs <folder> [--only=canvas-en-light-280,timeline…] [states…]
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { settled } from "../canvas/window.mjs";
import { openHarness } from "../harness.ts";
import { openGit } from "./page.ts";
import { pause, STATES } from "./states.ts";

const [folder, ...rest] = process.argv.slice(2);
const only = rest
  .find((one) => one.startsWith("--only="))
  ?.slice(7)
  .split(",") ?? [""];
const names = rest.filter((one) => !one.startsWith("--only="));
if (!folder || names.some((name) => !(name in STATES))) {
  console.error(`node tests/ui/git/shots.mjs <folder> [${Object.keys(STATES).join(" ")}]`);
  process.exit(2);
}
const out = resolve(folder);
const wanted = names.length > 0 ? names : Object.keys(STATES);
const parts = Map.groupBy(wanted, (name) => name.split("-")[0]);
const jobs = ["canvas", "timeline"].flatMap((look) =>
  ["en", "ko"].flatMap((language) =>
    ["light", "dark"].flatMap((theme) =>
      [280, 560].flatMap((width) =>
        only.some((start) => `${look}-${language}-${theme}-${width}`.startsWith(start))
          ? [...parts].map(([part, states]) => ({ look, language, theme, width, part, states }))
          : [],
      ),
    ),
  ),
);
const harness = await openHarness();
let failed = 0;

async function shoot({ part, states, ...options }) {
  const { look, language, theme, width } = options;
  const where = join(out, `${look}-${language}-${theme}-${width}`);
  mkdirSync(where, { recursive: true });
  // Several of them in a row, and all in one window: a part that is scrolled is cut in its picture.
  const size = { width: (width + 42) * 4 + 14, height: 1700 };
  const view = await openGit(harness, states, { ...options, size });
  const { page } = view;
  try {
    await settled(view);
    // `Saved` goes away after a moment, so it comes last.
    const last = states.filter((state) => state.endsWith("-saved"));
    for (const state of [...states.filter((state) => !last.includes(state)), ...last]) {
      const { act } = STATES[state];
      if (!act) continue;
      await act(page.locator(`[data-piece="${state}"]`));
      await pause(page);
    }
    await page.evaluate(() => document.activeElement?.blur());
    if (last.length === 0) await settled(view);
    const height = await page
      .locator("[data-piece]")
      .evaluateAll((all) => Math.max(...all.map((one) => one.getBoundingClientRect().bottom)));
    const clip = { x: 0, y: 44, width: size.width, height: Math.ceil(height) - 30 };
    await page.screenshot({ path: join(where, `all-${part}.png`), clip });
    for (const state of states)
      await page
        .locator(`[data-piece="${state}"]`)
        .screenshot({ path: join(where, `${state}.png`) });
    if (view.problems.length > 0) throw new Error(view.problems.join("\n"));
  } catch (error) {
    failed += 1;
    console.error(`${part} ${look} ${language} ${theme} ${width}: ${error.message}`);
  } finally {
    await view.close();
  }
}
/** Pages that are drawn at the same time. The computer has other work too. */
await Promise.all(
  Array.from({ length: 5 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await shoot(job);
  }),
);
await harness.close();
console.log(`${out}: ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
