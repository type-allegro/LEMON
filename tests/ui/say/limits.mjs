#!/usr/bin/env node
// A usage limit in each of its states as pictures of both screens, in both languages, light and dark, at
// 1440 px and in the narrowest window: `<screen>-<state>-<width>-<language>-<theme>.png`.
//   node tests/ui/say/limits.mjs <folder> [<screen>-<state> …]
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { settled } from "../canvas/window.mjs";
import { openHarness } from "../harness.ts";
import { choose as onCanvas } from "../levels/window.mjs";
import { CLAUDE, CODEX, reached, SENTENCES } from "../story/limit.ts";
import { choose as onTimeline } from "../wide/open.ts";

const DAY = 24 * 60;
const WIDTHS = { 1440: 900, 360: 720 };
const isSmall = (page) => page.viewportSize().width < 720;

/** How the conversation stands. `told`: its notification is set. */
const ENDS = {
  ahead: {},
  day: { until: DAY + 149 },
  told: { told: true },
  over: { until: -31 },
  unknown: { until: null },
  far: { until: 12 * DAY },
  long: { text: SENTENCES.long },
  refused: { press: true },
};
/** As the main process words it, in the language of the window. */
const REFUSED = {
  en: "64 notifications wait already. Cancel one of them first.",
  ko: "이미 알림 64개가 설정되어 있습니다. 먼저 하나를 취소하세요.",
};
const canvasTalk = (page) => page.keyboard.press("Control+l");
const timelineTalk = (page) =>
  onTimeline(page, { call: null, right: "talk", tab: "time", page: isSmall(page) ? "talk" : null });

/** The places of a step, and those where the word of the conversation stands. */
const PLACES = {
  canvas: {
    plan: () => {},
    // The pill of a narrow window has the word once no request waits there.
    pill: { calm: true },
    card: (page) =>
      page
        .locator(isSmall(page) ? '.cv-row[data-look="limit"] >> nth=0' : '[data-step="s3"]')
        .click(),
    60: (page) => onCanvas(page, { zoom: 60, place: null }),
    200: (page) => onCanvas(page, { zoom: 200, focus: "s3", place: null }),
  },
  timeline: {
    plan: (page) => onTimeline(page, isSmall(page) ? {} : { step: null, right: "plan" }),
    step: (page) =>
      onTimeline(
        page,
        isSmall(page) ? { step: "b3", page: "step" } : { step: "b3", right: "step" },
      ),
    page: (page) => onTimeline(page, { step: "s3", page: "step" }),
    large: (page) => onTimeline(page, { wide: true }),
  },
};
/** A narrow window has neither the levels of the zoom nor the large timeline. */
const WIDE_ONLY = ["canvas-at-60", "canvas-at-200", "timeline-at-large"];

const SHOTS = Object.fromEntries(
  [
    ["canvas", "lite", canvasTalk],
    ["timeline", "pro", timelineTalk],
  ].flatMap(([screen, mode, open]) => [
    ...Object.entries(ENDS).map(([name, { told, press, ...at }]) => [
      `${screen}-${name}`,
      { mode, at, told, press, act: open },
    ]),
    ...Object.entries(PLACES[screen]).map(([name, act]) => [
      `${screen}-at-${name}`,
      { mode, at: { calls: [CLAUDE, CODEX] }, act, calm: act.calm },
    ]),
  ]),
);

const [folder, ...names] = process.argv.slice(2);
if (!folder || names.some((name) => !(name in SHOTS))) {
  console.error(`node tests/ui/say/limits.mjs <folder> [${Object.keys(SHOTS).join(" ")}]`);
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });
const jobs = (names.length > 0 ? names : Object.keys(SHOTS)).flatMap((name) =>
  Object.entries(WIDE_ONLY.includes(name) ? { 1440: WIDTHS[1440] } : WIDTHS).flatMap(
    ([width, height]) =>
      ["en", "ko"].flatMap((language) =>
        ["light", "dark"].map((theme) => ({
          ...{ name, language, theme },
          size: { width: Number(width), height },
        })),
      ),
  ),
);

const harness = await openHarness();
let failed = 0;
async function shoot({ name, language, theme, size }) {
  const { mode, at, told, press, act, calm } = SHOTS[name];
  const { options, events, reminders } = reached(
    size.width < 720 ? `${mode}-list` : `${mode}-now`,
    at,
  );
  const change = (sample) => {
    options.change(sample);
    if (calm) sample.state.requests = [];
  };
  const answers = press ? { remind: { error: { message: REFUSED[language] } } } : {};
  const view = await harness.open({ ...options, change, size, language, theme, answers });
  const { page } = view;
  try {
    await settled(view);
    await view.happen(events);
    await settled(view);
    if (typeof act === "function") await act(page);
    if (told) await view.send({ type: "reminders", reminders });
    await settled(view);
    if (press) {
      await page.locator(".say-limit-end button").click();
      await page.locator(".say-refused").waitFor();
    }
    if (view.problems.length > 0) throw new Error(view.problems.join("\n"));
    await page.screenshot({ path: join(out, `${name}-${size.width}-${language}-${theme}.png`) });
  } catch (error) {
    failed += 1;
    console.error(`${name} ${size.width} ${language} ${theme}: ${error.message}`);
  } finally {
    await view.close();
  }
}
const all = jobs.length;
/** Pages that are drawn at the same time. The computer has other work too. */
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await shoot(job);
  }),
);
await harness.close();
console.log(`${all - failed} pictures, ${failed} failed, in ${out}`);
process.exit(failed > 0 ? 1 : 0);
