#!/usr/bin/env node
// The tab `Conversation` in each of its states as pictures.
//   node tests/ui/talk/shots.mjs <folder> [called failed …] [--language=ko,en] [--theme=light,dark]
//     [--size=wide,narrow]
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { NARROW, openTalk, TABS, WIDE } from "./scenes.ts";

/** Pages that are drawn at the same time. The computer has other work too. */
const AT_ONCE = 4;
const SIZES = { wide: WIDE, narrow: NARROW };

const args = process.argv.slice(2);
const option = (name, usual) =>
  (args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? usual).split(",");
const [folder, ...names] = args.filter((arg) => !arg.startsWith("--"));
if (!folder || names.some((name) => !(name in TABS))) {
  console.error(`node tests/ui/talk/shots.mjs <folder> [${Object.keys(TABS).join(" ")}]`);
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });

const jobs = (names.length > 0 ? names : Object.keys(TABS)).flatMap((at) =>
  option("size", "wide,narrow").flatMap((size) =>
    option("language", "ko,en").flatMap((language) =>
      option("theme", "light,dark").map((theme) => ({ at, size, language, theme })),
    ),
  ),
);
const harness = await openHarness();
let failed = 0;
async function draw({ at, size, language, theme }) {
  const name = [at, size, language, theme].join("-");
  let view;
  try {
    view = await openTalk(harness, { at, language, theme, size: SIZES[size] });
    if (view.problems.length > 0) throw new Error(view.problems.join("; "));
    // The menu lies outside the column.
    const clip = size === "wide" ? { x: 1000, y: 38, width: 440, height: 470 } : undefined;
    writeFileSync(join(out, `${name}.png`), await view.page.screenshot({ clip }));
  } catch (error) {
    failed += 1;
    console.error(`${name}: ${error instanceof Error ? error.message : error}`);
  } finally {
    await view?.close();
  }
}
const left = [...jobs];
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let job = left.shift(); job; job = left.shift()) await draw(job);
  }),
);
await harness.close();
console.log(`${jobs.length - failed} pictures, ${failed} failed, in ${out}`);
process.exit(failed > 0 ? 1 : 0);
