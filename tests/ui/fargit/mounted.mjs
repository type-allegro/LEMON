#!/usr/bin/env node
// Every place with a part for the folder of a paired computer (look.ts), as a picture of the whole window:
// `<place>-<language>-<theme>-<width>.png`.
//   node tests/ui/fargit/mounted.mjs <folder> [places…] [--language=en,ko] [--theme=light,dark]
//     [--width=1440,360]
// `changes-*` takes every place that begins so.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { FAR, NAMES, openPlace, withinOf } from "./look.ts";
import { SLIM, WIDE } from "../git/places.ts";

const args = process.argv.slice(2);
const option = (name, all) =>
  args
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.slice(name.length + 3)
    .split(",") ?? all;
const [folder, ...asked] = args.filter((arg) => !arg.startsWith("--"));
const fits = (place, name) =>
  name.endsWith("*") ? place.startsWith(name.slice(0, -1)) : place === name;
const wanted = NAMES.filter((place) => asked.length === 0 || asked.some((one) => fits(place, one)));
if (!folder || wanted.length === 0) {
  console.error(`node tests/ui/fargit/mounted.mjs <folder> [${NAMES.join(" ")}]`);
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });
const sizes = option("width", ["1440", "360"]).map((width) => (width === "360" ? SLIM : WIDE));
const jobs = wanted.flatMap((place) =>
  option("language", ["en", "ko"]).flatMap((language) =>
    option("theme", ["light", "dark"]).flatMap((theme) =>
      sizes.map((size) => ({ place, language, theme, size })),
    ),
  ),
);

const harness = await openHarness();
let failed = 0;
async function work() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { place, ...look } = job;
    const name = `${place}-${look.language}-${look.theme}-${look.size.width}`;
    try {
      const view = await openPlace(harness, place, look);
      const part = view.page.locator(`${withinOf(place)} ${FAR}`).first();
      if ((await part.count()) > 0) await part.scrollIntoViewIfNeeded();
      await view.page.screenshot({ path: join(out, `${name}.png`) });
      await view.close();
    } catch (error) {
      failed += 1;
      console.error(`${name}: ${error.message}`);
    }
  }
}
/** Pages that are drawn at the same time. The computer has other work too. */
await Promise.all(Array.from({ length: 5 }, work));
await harness.close();
console.log(`${out}: ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
