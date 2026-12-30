#!/usr/bin/env node
// `My turn` after an approval, the card of a rest on the canvas and in the timeline, and the line of a work
// whose rest waits, as pictures: in both languages, light and dark.
//   node tests/ui/apply/turn.shots.mjs <folder> [states…]
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { APPROVE, SCREENS, STILL } from "./open.ts";
import { ASIDE, BEFORE, DISCARD, inTheme } from "./rest.states.ts";
import { inPlace, openRest, REST, WHOLE } from "./rest.ts";
import {
  approveAll,
  approvePart,
  approveRest,
  askOf,
  DONE,
  openTurn,
  restComes,
  toBench,
} from "./turn.ts";
import { openWork } from "./work.ts";

const press = async (view, request, name) => {
  await askOf(view.page, request).getByRole("button", { name }).click();
  await view.page.waitForTimeout(STILL);
};
const refuse = async (view) => {
  await view.answer(APPROVE, inPlace("build", "dist/reports"));
  await askOf(view.page, WHOLE).locator(".ui-button-answer:not(:disabled)").click();
  await askOf(view.page, WHOLE).getByRole("button", { name: ASIDE }).waitFor();
  await view.page.waitForTimeout(800);
};
const inTurn = (act) => async (options) => {
  const view = await openTurn(harness, options);
  await act(view);
  return view;
};
/** The card of the rest beside the map. */
const onMap = (act) => async (options) => {
  const view = await openRest(harness, SCREENS.canvas, { left: 3, ...options });
  await view.page.keyboard.press("Escape");
  await view.openRequest(REST);
  const card = view.page.locator(`.cd-card[data-request="${REST}"]`);
  await card.waitFor();
  await view.page.waitForTimeout(STILL);
  await act?.(card);
  return view;
};
/** What a person sees, and what is drawn of it: all, or one part of the window. */
const STATES = {
  "turn-0-request": inTurn(() => {}),
  "turn-1-applied": inTurn((view) => approveAll(view)),
  "turn-2-committed": inTurn(async (view) => {
    await approveAll(view);
    await view.page.waitForTimeout(800);
    await view.page.locator(`${DONE} .git-end`).click();
    await view.page.locator(`${DONE} [data-git="push"]`).waitFor();
  }),
  "turn-3-part": inTurn((view) => approvePart(view)),
  "turn-4-part-and-rest": inTurn(async (view) => {
    await approvePart(view);
    await restComes(view);
  }),
  "turn-5-all-of-it": inTurn(async (view) => {
    await approvePart(view);
    await restComes(view);
    await approveRest(view);
  }),
  "turn-6-refused": inTurn(refuse),
  "turn-7-moved": inTurn(async (view) => {
    await refuse(view);
    const moved = [
      ["build", "build.moved"],
      ["dist/reports", "dist/reports.moved-2"],
    ];
    await approveAll(view, { button: ASIDE, moved });
  }),
  "turn-8-rest-asks": async (options) => {
    const view = await openRest(harness, SCREENS.timeline, { left: 3, ...options });
    await toBench(view);
    await view.page.waitForTimeout(STILL);
    await press(view, REST, BEFORE);
    await press(view, REST, DISCARD);
    return view;
  },
  "map-rest": onMap(),
  "map-rest-names": onMap((card) => card.getByRole("button", { name: BEFORE }).click()),
  "map-rest-asks": onMap((card) => card.getByRole("button", { name: DISCARD }).click()),
  "work-rest": (options) => openWork(harness, { stage: "asked", left: 2, ...options }),
};

const [folder, ...names] = process.argv.slice(2);
if (!folder || names.some((name) => !(name in STATES))) {
  console.error(`node tests/ui/apply/turn.shots.mjs <folder> [${Object.keys(STATES).join(" ")}]`);
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });
const jobs = (names.length > 0 ? names : Object.keys(STATES)).flatMap((state) =>
  ["en", "ko"].map((language) => ({ state, language })),
);
let drawn = 0;
let failed = 0;
const harness = await openHarness();
async function shoot({ state, language }) {
  let view;
  try {
    view = await STATES[state]({ language, theme: "light" });
    await view.page.waitForTimeout(500);
    for (const theme of ["light", "dark"]) {
      if (theme === "dark") await inTheme(view.page, theme);
      await view.page.screenshot({ path: join(out, `${state}-${language}-${theme}.png`) });
      drawn += 1;
    }
    if (view.problems.length > 0) throw new Error(view.problems.join("\n"));
  } catch (error) {
    failed += 1;
    console.error(`${state}, ${language}: ${error.message}`);
  } finally {
    await view?.close();
  }
}
/** Pages that are drawn at the same time. The computer has other work too. */
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await shoot(job);
  }),
);
await harness.close();
console.log(`${drawn} pictures, ${failed} failed`);
process.exitCode = failed > 0 ? 1 : 0;
