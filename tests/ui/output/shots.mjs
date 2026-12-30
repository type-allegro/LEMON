#!/usr/bin/env node
// The commands of a step in each place and state as pictures, in both languages, light and dark:
// `<place>-<state>-<language>-<theme>.png` of the window, and below `near/` the place alone.
//   node tests/ui/output/shots.mjs <folder> [places…]
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { several } from "./commands.ts";
import {
  EACH,
  FAILED,
  LOOKS,
  NONE,
  PASSED,
  press,
  RUNNING,
  settled,
  time,
  withPlace,
} from "./open.mjs";

const STATES = { running: RUNNING, passed: PASSED, failed: FAILED, none: NONE };
const SMALL = { width: 360, height: 760 };
/** By the name of the picture: the place, and how it is opened. */
const SHOTS = {
  "part-canvas": { place: "canvas", size: { width: 420, height: 640 } },
  "part-timeline": { place: "timeline", size: { width: 420, height: 640 } },
  "part-canvas-280": { place: "canvas", hash: "#280", size: { width: 300, height: 640 } },
  "part-timeline-280": { place: "timeline", hash: "#280", size: { width: 300, height: 640 } },
  card: { place: "card" },
  tab: { place: "tab" },
  page: { place: "page" },
  "page-360": { place: "page", size: SMALL },
};

const [folder, ...names] = process.argv.slice(2);
if (!folder || names.some((name) => !(name in SHOTS))) {
  console.error(`node tests/ui/output/shots.mjs <folder> [${Object.keys(SHOTS).join(" ")}]`);
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(join(out, "near"), { recursive: true });

const jobs = (names.length > 0 ? names : Object.keys(SHOTS)).flatMap((name) =>
  [...Object.keys(STATES), "folded", "all"].flatMap((state) =>
    LOOKS.map((look) => ({ name, state, ...look })),
  ),
);
const harness = await openHarness();
let failed = 0;

async function shoot({ name, state, language, theme }) {
  const { place, ...options } = SHOTS[name];
  // Before one that stays folded, and one that shows all, stand eight commands.
  const isMany = state === "folded" || state === "all";
  const events = isMany ? several(8, time(40)) : EACH;
  await withPlace(harness, place, { ...options, language, theme, events }, async (all) => {
    // The card has three of the four, so the oldest comes with the others.
    if (state === "all" || (name === "card" && state === "passed"))
      await all.out.locator(".out-all").click();
    if (!isMany) await press(all.view, all.out, STATES[state]);
    if (place === "page") await all.out.evaluate((one) => one.scrollIntoView({ block: "end" }));
    await settled(all.view);
    await all.page.mouse.move(0, 0);
    const picture = `${name}-${state}-${language}-${theme}.png`;
    await all.page.screenshot({ path: join(out, picture) });
    await all.place.screenshot({ path: join(out, "near", picture) });
  }).catch((error) => {
    failed += 1;
    console.error(`${name} ${state} ${language} ${theme}: ${error.message}`);
  });
}
/** Pages that are drawn at the same time. The computer has other work too. */
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await shoot(job);
  }),
);
await harness.close();
console.log(`${out}: ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
