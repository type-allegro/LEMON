#!/usr/bin/env node
// The canvas and the timeline with a paired computer as pictures of the app, in both languages, light
// and dark: `<state>-<language>-<theme>.png` of the window.
//   node tests/ui/far/shots.mjs <folder> [states…] [--language=ko,en] [--theme=light,dark]
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { openFar, STATES } from "./states.ts";

/** Pages that are drawn at the same time. The computer has other work too. */
const AT_ONCE = 2;

const args = process.argv.slice(2);
const option = (name, usual) =>
  (args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? usual).split(",");
const [folder, ...names] = args.filter((arg) => !arg.startsWith("--"));
if (!folder || names.some((name) => !(name in STATES))) {
  console.error(`node tests/ui/far/shots.mjs <folder> [${Object.keys(STATES).join(" ")}]`);
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });

const left = (names.length > 0 ? names : Object.keys(STATES)).flatMap((state) =>
  option("language", "ko,en").flatMap((language) =>
    option("theme", "light,dark").map((theme) => ({ state, language, theme })),
  ),
);
const all = left.length;
const harness = await openHarness();
let failed = 0;
async function draw({ state, language, theme }) {
  const name = `${state}-${language}-${theme}`;
  let view;
  try {
    view = await openFar(harness, STATES[state], { language, theme });
    writeFileSync(join(out, `${name}.png`), await view.page.screenshot());
    if (view.problems.length > 0) throw new Error(view.problems.join("; "));
  } catch (error) {
    failed += 1;
    console.error(`${name}: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
  } finally {
    await view?.close();
  }
}
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let job = left.shift(); job; job = left.shift()) await draw(job);
  }),
);
await harness.close();
console.log(`${all - failed} pictures, ${failed} failed, in ${out}`);
if (failed > 0) process.exitCode = 1;
