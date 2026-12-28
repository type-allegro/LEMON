// The timeline beside the drafts (docs/desktop.md section 20.3): the tracks of the sample are turned
// into events, and what the calculations answer for them must stand where the drafts draw it. The
// pictures go to out/timeline: each has the draft above and the answer below, at the same size.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  axisOf,
  build,
  drawn,
  liveScale,
  rowsOf,
  timeText,
  wholeScale,
  xOf,
} from "../../../ui/pro/timeline/calc/index.ts";
import { madeProject } from "../../../ui/pro/timeline/calc/madeEvents.ts";
import { RULE, headText, pageHtml, tracksHtml, widths } from "./page.mjs";
import { MINUTE, clock, eventsOf } from "./sample.mjs";

const OUT = new URL("../../../out/timeline/", import.meta.url);
const DRAFT = new URL("../../../docs/design/app/screens/index.html", import.meta.url).href;
const BIG = { width: 1440, side: 236, px: 26, span: 42 };
const SMALL = { width: 480, side: 186, px: 22, span: 11.7 };

/**
 * What each picture of the drafts shows. Where the rules answer something else than the draft,
 * `order` and `heads` say what, and the comment why.
 */
const SCENES = {
  ask: { run: "RUN", now: 871, chosen: "step:budget" },
  two: { run: "RUN", now: 871, chosen: "step:csv" },
  calm: { run: "LATER", now: 875, done: ["csv"] },
  undo: { run: "LATER", now: 875, done: ["csv"] },
  // The oldest running task stands first, and its minutes are those of what it did then: Codex had
  // been editing for 12 minutes, the draft counts the 18 since the task began.
  rewind: {
    ...{ run: "LATER", now: 875, at: 850, done: ["csv"] },
    order: ["csv", "budget", "bench", "readme"],
    heads: { csv: "12 min" },
  },
  // What waits stands first. The draft draws no clip of the request to apply the copy.
  apply: {
    ...{ run: "APPLY", now: 873, chosen: "step:csv", asks: ["csv"] },
    order: ["csv", "budget", "bench", "readme"],
    asked: "csv",
  },
  // `on main` needs a merge, and this track of the draft has none: its end is shown.
  far: { run: "SHOPRUN", now: 871, chosen: "step:refund", heads: { coupon: "13:59" } },
  // The narrow draft leaves the minutes out for the names.
  small: { run: "RUN", now: 871, chosen: "step:budget", bare: true, ...SMALL },
};

let browser;

/** Opens a draft and reads from its page the sample and the boxes of its timeline. */
async function draftOf(view, language, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  // The sample's tracks are inside of the script of the drafts; it hands them to MORE.
  await page.addInitScript(() => {
    let more;
    Object.defineProperty(window, "MORE", {
      get: () => more && ((parts) => more((window.SAMPLE = parts))),
      set: (made) => (more = made),
    });
  });
  await page.goto(`${DRAFT}?mode=pro&view=${view}&lang=${language}`);
  await page.evaluate(() => document.fonts.ready);
  const read = await page.evaluate(() => {
    const { RUN, LATER, SHOPRUN, SHOPN, EV, tt } = window.SAMPLE;
    const number = (box, name) => parseFloat(box.style[name]);
    const tracks = [...document.querySelectorAll(".track")].map((track) => ({
      name: track.querySelector(".h > span:not(.lgs)").textContent,
      time: track.querySelector(".h time").textContent,
      waits: track.querySelector(".h time").className === "w",
      chosen: track.classList.contains("on"),
      top: number(track, "top"),
      height: number(track, "height"),
      clips: [...track.querySelectorAll(".clip")].map((clip) => ({
        ...{ left: number(clip, "left"), width: number(clip, "width") },
        ...{ top: number(clip, "top"), height: number(clip, "height") },
        late: clip.classList.contains("late"),
        wait: clip.classList.contains("wait"),
        word: (clip.querySelector("b")?.textContent ?? "") !== "",
        mark: clip.querySelector("b svg") !== null,
        ticks: [...clip.querySelectorAll("i")].map((i) => number(clip, "left") + number(i, "left")),
      })),
    }));
    const labels = [...document.querySelectorAll(".rule span")].map((label) => label.textContent);
    const head = document.querySelector(".headline");
    const names = Object.fromEntries([
      ...Object.keys(RUN).map((key) => [key, tt(key)]),
      ...Object.entries(SHOPN),
    ]);
    const box = document.querySelector(".time").getBoundingClientRect().toJSON();
    return {
      ...{ runs: { RUN, LATER, SHOPRUN }, ev: EV, names, tracks, labels, box },
      head: { left: number(head, "left"), label: head.textContent },
    };
  });
  const picture = await page.locator(".time").screenshot();
  await page.close();
  return { ...read, picture };
}

/** The view `apply` changes one track of the sample by hand. */
function runOf(scene, runs) {
  if (scene.run !== "APPLY") return runs[scene.run];
  const lanes = structuredClone(runs.LATER.budget.lanes);
  lanes[0][1].splice(-2, 2, [871, 0, "edit"]);
  return { ...runs.LATER, budget: { ...runs.LATER.budget, lanes } };
}

function answer(scene, draft, language) {
  const { width, side, px, span } = { ...BIG, ...scene };
  const run = runOf(scene, draft.runs);
  const sample = eventsOf({ ...scene, run, ev: draft.ev, names: draft.names });
  const { now } = sample;
  const at = scene.at === undefined ? null : clock(scene.at);
  const model = build(sample.events, sample.plan, sample.calls);
  const rows = rowsOf(model, { now, at, chosen: scene.chosen ?? null });
  const from = now - span * MINUTE;
  const scale = { width: width - side, perPx: MINUTE / px, from, live: span * px };
  const height = draft.box.height - 30;
  const seen = { now, at, top: 0, bottom: height - RULE, words: widths(language) };
  const tracks = drawn(rows, scale, seen);
  const axis = axisOf(scale, { now, at, language });
  return { rows, tracks, axis, side, height, moment: at ?? now, language, timeText, scale };
}

const near = (a, b, what) => assert.ok(Math.abs(a - b) < 0.11, `${what}: ${a} is not ${b}`);
const sorted = (clips) => [...clips].sort((a, b) => a.top - b.top || a.left - b.left);

// Four pages at a time in one browser.
describe("the pictures", { concurrency: 4 }, () => {
  before(async () => {
    mkdirSync(OUT, { recursive: true });
    browser = await chromium.launch();
  });
  after(() => browser?.close());

  for (const language of ["en", "ko"])
    for (const [view, scene] of Object.entries(SCENES))
      test(`${view} in ${language} stands where the draft has it`, async () => {
        const { width, side } = { ...BIG, ...scene };
        const draft = await draftOf(view, language, width);
        const mine = answer(scene, draft, language);
        const name = (row) => row.name.text ?? row.name;

        const html = pageHtml("light", width, [
          `<h2>${view}, ${language}: the draft</h2><img class="draft" src="data:image/png;base64,${draft.picture.toString("base64")}">`,
          `<h2>The calculations</h2>${tracksHtml(mine)}`,
        ]);
        const file = new URL(`${view}-${language}.html`, OUT);
        writeFileSync(file, html);
        const page = await browser.newPage({ viewport: { width, height: 500 } });
        await page.goto(file.href);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: fileURLToPath(new URL(`${view}-${language}.png`, OUT)),
          fullPage: true,
        });
        await page.close();

        assert.deepEqual(
          mine.rows.map(name),
          scene.order?.map((key) => draft.names[key]) ?? draft.tracks.map((track) => track.name),
        );
        assert.deepEqual(
          mine.axis.marks.flatMap((mark) => mark.label ?? []),
          draft.labels,
        );
        assert.equal(mine.axis.head.label, draft.head.label);
        near(side + mine.axis.head.x, draft.head.left, "playhead");

        for (const track of draft.tracks) {
          const row = mine.rows.find((known) => name(known) === track.name);
          const key = Object.keys(draft.names).find((known) => draft.names[known] === track.name);
          assert.equal(row.height, track.height, track.name);
          assert.equal(row.chosen, track.chosen, track.name);
          if (!scene.order) assert.equal(RULE + row.top, track.top, track.name);
          const head = headText(row, mine.moment, language, timeText);
          const wanted = scene.heads?.[key];
          if (wanted) assert.equal(head, language === "ko" ? wanted.replace(" min", "분") : wanted);
          else if (!scene.bare) {
            assert.equal(head, track.time, track.name);
            assert.equal(row.state === "waits", track.waits, track.name);
          }
          if (scene.asked === key) continue;

          const { clips, ticks } = mine.tracks.find((known) => known.key === row.key);
          const boxes = sorted(clips.map((clip) => ({ ...clip, left: side + clip.x })));
          const drafts = sorted(track.clips);
          assert.equal(boxes.length, drafts.length, `${track.name}: clips`);
          drafts.forEach((clip, i) => {
            const box = boxes[i];
            const what = `${track.name}, clip ${i}`;
            for (const edge of ["left", "width", "top", "height"])
              near(box[edge], clip[edge], what);
            assert.equal(box.late, clip.late, what);
            if (!clip.late) assert.equal(box.kind === "wait", clip.wait, what);
            assert.equal(box.word || box.mark !== null, clip.word || clip.mark, `${what}: word`);
            assert.equal(box.mark !== null, clip.mark, `${what}: sign`);
            for (const left of clip.ticks)
              assert.ok(
                left < side ||
                  left > width ||
                  ticks.some((tick) => Math.abs(side + tick.x - left) < 0.2),
                `${what}: no tick at ${left}`,
              );
          });
        }
      });

  test("a made-up project at every scale, for the eye", async () => {
    const { events, plan, calls, now } = madeProject(4, 4_000, 14, 25_000);
    const model = build(events, plan, calls);
    const spans = [10_000, 5 * MINUTE, 46 * MINUTE, 6 * 60 * MINUTE, 3 * 1440 * MINUTE];
    const rows = rowsOf(model, { now, chosen: "step:s13" });
    const width = 1440;
    await Promise.all(
      [
        ["en", "dark"],
        ["ko", "light"],
      ].map(async ([language, theme]) => {
        const parts = [
          ...spans.map((span) => liveScale(1204, now, span / 1204)),
          wholeScale(1204, model.events[0].at, now),
          liveScale(1204, now, (30 * 1440 * MINUTE) / 1204),
        ].map((scale) => {
          const seen = { now, top: 0, bottom: 166, words: widths(language) };
          const tracks = drawn(rows, scale, seen);
          const axis = axisOf(scale, { now, language });
          assert.ok(xOf(scale, now) <= 1204);
          assert.ok(axis.marks.some((mark) => mark.label));
          const boxes = tracks.reduce((sum, t) => sum + t.clips.length + t.ticks.length, 0);
          const minutes = Math.round((scale.perPx * 1204) / 600) / 100;
          const title = `<h2>${minutes} minutes on the width, ${boxes} clips and ticks</h2>`;
          const more = { rows, tracks, axis, side: 236, height: 188, moment: now };
          return title + tracksHtml({ ...more, language, timeText });
        });
        const file = new URL(`scales-${language}.html`, OUT);
        writeFileSync(file, pageHtml(theme, width, parts));
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        await page.goto(file.href);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: fileURLToPath(new URL(`scales-${language}.png`, OUT)),
          fullPage: true,
        });
        await page.close();
      }),
    );
  });
});
