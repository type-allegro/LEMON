#!/usr/bin/env node
// What a paired computer did, as pictures of the timeline and of the canvas.
//   node tests/ui/farwork/shots.mjs <folder> [states…] [--language=ko,en] [--theme=light,dark]
// Each state is a scene of the reference in which some conversations run on a paired computer. It writes
// `<state>-<language>-<theme>.png` with twice the pixels.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openHarness } from "../harness.ts";
import { LONG_COMPUTER } from "../setup/table.ts";
import { computersAre, NAS, STUDIO, withFar } from "./there.ts";

const AT_ONCE = 3;
const LONG = { ...NAS, name: LONG_COMPUTER };
const OWN = [{ on: NAS, convs: ["t2"] }];
const TWO = [
  { on: NAS, convs: ["t1", "t2"] },
  { on: STUDIO, convs: ["t5"] },
];
const TEN_MINUTES = 600_000;

const onTimeline = (change) => (page) =>
  page.evaluate(async (change) => {
    (await window.harness.app.timeline()).useTimeline.getState().set(change);
  }, change);
const onCanvas = (change) => (page) =>
  page.evaluate(async (change) => {
    (await window.harness.app.canvas()).useCanvas.getState().set(change);
  }, change);
/** Unfolds what the newest command of a paired computer wrote. */
const unfold = async (page) => page.locator(".out-row:has(.where)").first().click();

/** @type {Record<string, { scene: string; size?: object; show?: (page: any) => Promise<unknown> }>} */
const PLACES = {
  timeline: { scene: "pro-now" },
  agents: { scene: "pro-now", show: onTimeline({ group: "agent" }) },
  files: { scene: "pro-now", show: onTimeline({ group: "file" }) },
  talk: { scene: "pro-now", show: onTimeline({ right: "talk" }) },
  output: {
    scene: "pro-now",
    async show(page) {
      await onTimeline({ right: "step", step: "s3" })(page);
      await unfold(page);
    },
  },
  narrow: { scene: "pro-list", size: { width: 424, height: 900 } },
  least: { scene: "pro-list", size: { width: 360, height: 900 } },
  canvas: { scene: "lite-now" },
  small: { scene: "lite-now", size: { width: 960, height: 720 } },
  near: { scene: "lite-zoom-200" },
  mid: { scene: "lite-zoom-60" },
  far: { scene: "lite-zoom-25" },
  card: {
    scene: "lite-now",
    async show(page) {
      await onCanvas({ step: "s3" })(page);
      await unfold(page);
    },
  },
};
/** With a computer that is connected, with one that is away, with a long name, and with two of them. */
const HOW = {
  on: { moves: OWN },
  away: { moves: OWN, isAway: true },
  long: { moves: [{ on: LONG, convs: ["t1", "t2"] }] },
  two: { moves: TWO },
  gone: { moves: TWO, isAway: true },
};

const args = process.argv.slice(2);
const option = (name, all) =>
  args
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.slice(name.length + 3)
    .split(",") ?? all;
const [folder, ...names] = args.filter((arg) => !arg.startsWith("--"));
const states = Object.keys(PLACES).flatMap((place) =>
  Object.keys(HOW).map((how) => `${place}-${how}`),
);
const isChosen = (state) =>
  names.length === 0 ||
  names.some((name) => (name.endsWith("*") ? state.startsWith(name.slice(0, -1)) : state === name));
if (!folder || !states.some(isChosen)) {
  console.error(`node tests/ui/farwork/shots.mjs <folder> [${states.join(" ")}]`);
  process.exit(2);
}
const out = resolve(folder);
mkdirSync(out, { recursive: true });

const harness = await openHarness();
const jobs = states
  .filter(isChosen)
  .flatMap((state) =>
    option("language", ["ko", "en"]).flatMap((language) =>
      option("theme", ["light", "dark"]).map((theme) => ({ state, language, theme })),
    ),
  );
const problems = [];
async function work() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { state, language, theme } = job;
    const [place, how] = state.split("-");
    const { show, ...options } = PLACES[place];
    const { moves, isAway } = HOW[how];
    const name = `${state}-${language}-${theme}`;
    try {
      await withFar(harness, { ...options, moves, language, theme, pixels: 2 }, async (view) => {
        const { page } = view;
        await show?.(page);
        if (isAway) {
          // It was read last ten minutes ago.
          await page.waitForTimeout(300);
          await page.clock.setFixedTime((await page.evaluate(() => Date.now())) + TEN_MINUTES);
          await computersAre(
            view,
            moves.map(({ on }) => ({ ...on, state: "away" })),
          );
          await page.waitForTimeout(1_200);
        }
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(out, `${name}.png`) });
      });
    } catch (error) {
      problems.push(`${name}: ${error.message}`);
    }
  }
}
await Promise.all(Array.from({ length: AT_ONCE }, work));
await harness.close();
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
