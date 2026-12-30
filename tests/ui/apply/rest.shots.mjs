#!/usr/bin/env node
// What a partial approval left out, and a folder in the way, as pictures: in both screens, both
// languages, light and dark, at 1440 px and in the narrowest window.
//   node tests/ui/apply/rest.shots.mjs <folder> [--only=canvas-en-light-wide,…] [states…]
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { SCREENS } from "./open.ts";
import { inTheme, openState, SIZES, STATES } from "./rest.states.ts";

const [folder, ...rest] = process.argv.slice(2);
const only = rest
  .find((one) => one.startsWith("--only="))
  ?.slice(7)
  .split(",") ?? [""];
const names = rest.filter((one) => !one.startsWith("--only="));
if (!folder || names.some((name) => !(name in STATES))) {
  console.error(`node tests/ui/apply/rest.shots.mjs <folder> [${Object.keys(STATES).join(" ")}]`);
  process.exit(2);
}
// Each state is opened once and drawn in both themes: opening it takes the time.
const jobs = Object.keys(SCREENS).flatMap((screen) =>
  ["en", "ko"].flatMap((language) =>
    Object.keys(SIZES).flatMap((size) => {
      const looks = ["light", "dark"].flatMap((theme) => {
        const place = `${screen}-${language}-${theme}-${size}`;
        if (!only.some((start) => place.startsWith(start))) return [];
        return [{ theme, to: join(resolve(folder), place) }];
      });
      if (looks.length === 0) return [];
      return (names.length > 0 ? names : Object.keys(STATES)).map((state) => ({
        ...{ screen, language, size, state, looks },
      }));
    }),
  ),
);
for (const { looks } of jobs) for (const { to } of looks) mkdirSync(to, { recursive: true });
const harness = await openHarness();
let drawn = 0;
let failed = 0;
async function shoot({ screen, state, size, language, looks }) {
  let view;
  try {
    const [{ theme }] = looks;
    view = await openState(harness, SCREENS[screen], state, { language, theme, size: SIZES[size] });
    for (const look of looks) {
      if (look.theme !== theme) await inTheme(view.page, look.theme);
      await view.page.screenshot({ path: join(look.to, `${state}.png`) });
      drawn += 1;
    }
    if (view.problems.length > 0) throw new Error(view.problems.join("\n"));
  } catch (error) {
    failed += 1;
    console.error(`${screen}, ${language}, ${size}, ${state}: ${error.message}`);
  } finally {
    await view?.close();
  }
}
/** Pages that are drawn at the same time. The computer has other work too. */
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await shoot(job);
  }),
);
await harness.close();
console.log(`${drawn} pictures, ${failed} failed`);
process.exitCode = failed > 0 ? 1 : 0;
