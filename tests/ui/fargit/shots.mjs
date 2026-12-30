#!/usr/bin/env node
// Every state of the parts of git for the folder of a paired computer, first connected and then away:
// `<look>-<language>-<theme>-<width>/<part>.png` and `<part>-away.png`, all states of a part side by side.
// In 280 px the computer has the longest name there can be.
//   node tests/ui/fargit/shots.mjs <folder> [--only=canvas-en-light-280,timeline…]
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openGit } from "../git/page.ts";
import { pause, STATES } from "../git/states.ts";
import { settled } from "../git/window.mjs";
import { openHarness } from "../harness.ts";
import { goesAway, keyAt, LONG, NAS } from "./there.ts";

const [folder, ...rest] = process.argv.slice(2);
const only = rest
  .find((one) => one.startsWith("--only="))
  ?.slice(7)
  .split(",") ?? [""];
if (!folder) {
  console.error("node tests/ui/fargit/shots.mjs <folder> [--only=canvas-en-light-280]");
  process.exit(2);
}
const out = resolve(folder);
// A repository is made at the computer that has the folder.
const names = Object.keys(STATES).filter((name) => !name.startsWith("init"));
const parts = Map.groupBy(names, (name) => name.split("-")[0]);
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
  const size = { width: (width + 42) * 4 + 14, height: 1900 };
  const there = width === 280 ? LONG : NAS;
  const view = await openGit(harness, states, { ...options, size, there });
  const { page } = view;
  const draw = async (name) => {
    await page.evaluate(() => document.activeElement?.blur());
    // The line of a computer that is away makes every piece higher, and the last one has to be in it too.
    await page.setViewportSize({ width: size.width, height: 6000 });
    const height = await page
      .locator("[data-piece]")
      .evaluateAll((all) => Math.max(...all.map((one) => one.getBoundingClientRect().bottom)));
    await page.setViewportSize({ width: size.width, height: Math.ceil(height) + 40 });
    const clip = { x: 0, y: 44, width: size.width, height: Math.ceil(height) - 30 };
    await page.screenshot({ path: join(where, `${name}.png`), clip });
  };
  try {
    await settled(view);
    // `Saved` goes away after a moment, so it comes last.
    const isLast = (state) => state.endsWith("-saved");
    for (const state of states.toSorted((a, b) => isLast(a) - isLast(b))) {
      const { act } = STATES[state];
      if (!act) continue;
      await act(page.locator(`[data-piece="${keyAt(there, state)}"]`));
      await pause(page);
    }
    if (!states.some(isLast)) await settled(view);
    await draw(part);
    await goesAway(view, there);
    await settled(view);
    await draw(`${part}-away`);
    if (view.problems.length > 0) throw new Error(view.problems.join("\n"));
  } catch (error) {
    failed += 1;
    console.error(`${where} ${part}: ${error.message}`);
  } finally {
    await view.close();
  }
}
async function work() {
  for (let job = jobs.shift(); job; job = jobs.shift()) await shoot(job);
}
/** Pages that are drawn at the same time. The computer has other work too. */
await Promise.all(Array.from({ length: 4 }, work));
await harness.close();
console.log(`${out}: ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
