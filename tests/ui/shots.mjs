#!/usr/bin/env node
// The app beside the approved drafts, at the same size.
//   node tests/ui/shots.mjs <folder> [names…] [--language=en,ko] [--theme=light,dark]
// For each line of tests/ui/table.ts it writes one picture with the draft at the left and the app at
// the right, and one with what differs, and says how many of the pixels do. Without names it takes
// what is built (`BUILT`). `lite-*` takes every line that begins so.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "./harness.ts";
import { compare } from "./compare.ts";
import { BUILT, chosen } from "./table.ts";

/** Pages that are drawn at the same time. The computer has other work too. */
const AT_ONCE = 6;

const args = process.argv.slice(2);
const option = (name, all) => {
  const given = args.find((arg) => arg.startsWith(`--${name}=`));
  return given ? given.slice(name.length + 3).split(",") : all;
};
const [folder, ...names] = args.filter((arg) => !arg.startsWith("--"));
if (!folder) {
  console.error(
    "node tests/ui/shots.mjs <folder> [names…] [--language=en,ko] [--theme=light,dark]",
  );
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });

const jobs = chosen(names.length > 0 ? names : BUILT).flatMap((shot) =>
  option("language", ["en", "ko"]).flatMap((language) =>
    option("theme", ["light", "dark"]).map((theme) => ({ shot, language, theme })),
  ),
);

const harness = await openHarness();
const lines = [];
let failed = 0;
async function work() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { shot, language, theme } = job;
    const name = `${shot.name}-${language}-${theme}`;
    try {
      const { beside, difference, share, sizes } = await compare(harness, shot, language, theme);
      writeFileSync(join(out, `${name}.png`), beside);
      writeFileSync(join(out, `${name}-difference.png`), difference);
      lines.push({ name, share, sizes });
    } catch (error) {
      failed += 1;
      lines.push({ name, share: 1, sizes: `FAILED ${error.message.split("\n")[0]}` });
    }
  }
}
await Promise.all(Array.from({ length: AT_ONCE }, work));
await harness.close();

lines.sort((a, b) => a.name.localeCompare(b.name));
const text = lines
  .map(({ name, share, sizes }) => `${(share * 100).toFixed(2).padStart(6)}%  ${name}  ${sizes}`)
  .join("\n");
writeFileSync(join(out, "shares.txt"), `${text}\n`);
console.log(text);
console.log(`${lines.length} compared, ${failed} failed, pictures in ${out}`);
if (failed > 0) process.exitCode = 1;
