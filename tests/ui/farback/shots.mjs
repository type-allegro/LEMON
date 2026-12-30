#!/usr/bin/env node
// The column at an earlier moment with a paired computer, in every state, both languages and both themes,
// in the three places of the timeline: `<place>-<state>-<language>-<theme>.png`.
//   node tests/ui/farback/shots.mjs <folder> [--only=bench-ready,wide…]
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { openState, STATES } from "./states.ts";

const [folder, ...rest] = process.argv.slice(2);
if (!folder) {
  console.error("node tests/ui/farback/shots.mjs <folder> [--only=bench-ready]");
  process.exit(2);
}
const only = rest
  .find((one) => one.startsWith("--only="))
  ?.slice(7)
  .split(",") ?? [""];
const out = resolve(folder);
mkdirSync(out, { recursive: true });
const jobs = ["bench", "wide", "narrow"].flatMap((place) =>
  Object.keys(STATES).flatMap((state) =>
    ["en", "ko"].flatMap((language) =>
      ["light", "dark"].flatMap((theme) => {
        const name = `${place}-${state}-${language}-${theme}`;
        return only.some((start) => name.startsWith(start))
          ? [{ name, state, options: { place, language, theme } }]
          : [];
      }),
    ),
  ),
);
const harness = await openHarness();
let failed = 0;

async function work() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const view = await openState(harness, job.state, job.options);
    try {
      await view.page.evaluate(() => document.activeElement?.blur());
      await view.page.mouse.move(0, 0);
      await view.page.waitForTimeout(200);
      await view.page.screenshot({ path: join(out, `${job.name}.png`) });
      if (view.problems.length > 0) throw new Error(view.problems.join("\n"));
    } catch (error) {
      failed += 1;
      console.error(`${job.name}: ${error.message}`);
    } finally {
      await view.close();
    }
  }
}
/** Pages that are drawn at the same time. The computer has other work too. */
await Promise.all(Array.from({ length: 4 }, work));
await harness.close();
console.log(`${out}: ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
