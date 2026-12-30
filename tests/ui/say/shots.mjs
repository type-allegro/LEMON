#!/usr/bin/env node
// The message bar of the canvas in each of its states as pictures of the app, in both languages, light
// and dark: `<state>-<language>-<theme>.png` of the window.
//   node tests/ui/say/shots.mjs <folder> [states…]
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { settled } from "../canvas/window.mjs";
import { openSay } from "./page.ts";
import { alone, inStates, LONG, LONG_KO, said, STATES } from "./states.mjs";

const WIDE = { width: 1280, height: 800 };
const SMALL = { width: 360, height: 720 };
const open = (page) => page.keyboard.press("Control+l");
const long = (language) => said(language === "ko" ? LONG_KO : LONG);
const both = (name) => async (page, language) => {
  await open(page);
  await page.getByRole("button", { name: language === "ko" ? "전체 보기" : "Show all" }).click();
  await page.locator(name).waitFor();
};
const REFUSED = {
  "session.send": {
    error: {
      code: "session.refused.ownWindow",
      args: {},
      message: "Claude Code is at work in its own window. Send this when its reply has ended.",
    },
  },
};
const typed = (language) =>
  language === "ko"
    ? "한도 검사에는 고정된 날짜를 쓰세요"
    : "Use fixed dates in the tests of the limit";

const SHOTS = {
  rest: { change: alone("turn") },
  "rest-in-lemon": { change: alone("now") },
  "rest-paused": { change: alone("paused") },
  "rest-ended": { change: alone("ended") },
  open: { act: open },
  "open-now": { change: alone("now"), act: open },
  "open-takes": { change: alone("takes"), act: open },
  "open-long": { answers: long, act: open },
  "open-whole": { answers: long, act: both(".cv-said > p[data-whole]") },
  "open-paused": { change: alone("paused"), act: open },
  "open-stopping": { change: alone("stopping"), act: open },
  "open-ended": { change: alone("ended"), act: open },
  "open-never": { change: alone("never"), act: open },
  "open-refused": {
    answers: () => REFUSED,
    act: async (page, language) => {
      await open(page);
      await page.keyboard.type(typed(language));
      await page.keyboard.press("Control+Enter");
      await page.locator(".say-refused").waitFor();
    },
  },
  "open-which": {
    act: async (page) => {
      await open(page);
      await page.locator(".cv-say-which").click();
      await page.locator(".ui-menu").waitFor();
    },
  },
  "large-rest": { scene: "lite-big" },
  "large-open": { scene: "lite-big", act: open },
  "small-rest": {
    scene: "lite-list",
    size: SMALL,
    act: (page) => page.locator(".cv-grab").click(),
  },
  "small-ended": {
    scene: "lite-list",
    size: SMALL,
    change: alone("ended"),
    act: (page) => page.locator(".cv-grab").click(),
  },
  "small-open": { scene: "lite-list", size: SMALL, answers: long, act: open },
  // The parts alone, in the look of each screen.
  "parts-canvas": { scene: "lite-now", parts: true },
  "parts-timeline": { scene: "pro-now", parts: true },
};

const [folder, ...names] = process.argv.slice(2);
if (!folder || names.some((name) => !(name in SHOTS))) {
  console.error(`node tests/ui/say/shots.mjs <folder> [${Object.keys(SHOTS).join(" ")}]`);
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });

const jobs = (names.length > 0 ? names : Object.keys(SHOTS)).flatMap((name) =>
  ["en", "ko"].flatMap((language) => ["light", "dark"].map((theme) => ({ name, language, theme }))),
);
const harness = await openHarness();
let failed = 0;

async function shoot({ name, language, theme }) {
  const { scene = "lite-now", size = WIDE, change, answers, act, parts } = SHOTS[name];
  const options = { scene, size, language, theme, change, answers: answers?.(language) };
  const view = parts
    ? await openSay(harness, {
        ...options,
        size: { width: 640, height: 1750 },
        change: inStates(Object.keys(STATES)),
      })
    : await harness.open(options);
  try {
    await settled(view);
    await act?.(view.page, language);
    await settled(view);
    if (view.problems.length > 0) throw new Error(view.problems.join("\n"));
    await view.page.screenshot({ path: join(out, `${name}-${language}-${theme}.png`) });
  } catch (error) {
    failed += 1;
    console.error(`${name} ${language} ${theme}: ${error.message}`);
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
