// What a conversation of a paired computer does on the canvas (docs/canvas-timeline.md section 15.2):
// the block of its step with the name of its computer, what it waits for, and what stays of that while
// the computer is away, at each level of the zoom.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { withBench } from "../bench/open.ts";
import { STILL } from "../cards/open.ts";
import { openHarness } from "../harness.ts";
import { measure } from "../measure.ts";
import { holdCursors } from "../canvas/window.mjs";
import { askedOf, computersAre, DIMMED, NAS, THERE, withFar } from "./there.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const SCENE = "lite-now";
/** One that waits for an answer at `b3`, and one that works at `s3`. */
const MOVES = [{ on: NAS, convs: ["t1", "t2"] }];
const AWAY = [{ ...NAS, state: "away" }];

const block = (page, step) => page.locator(`.cv-world [data-step="${step}"]`);
/** Where each block stands, and how it looks. */
const blocksOf = (page) =>
  page.locator(".cv-world [data-step]").evaluateAll((all) =>
    all.map((one) => {
      const { x, y, width, height } = one.getBoundingClientRect();
      return { step: one.dataset.step, look: one.className, x, y, width, height };
    }),
  );
/**
 * Of the step that is being done the lines of the last edit are not here, for the files of a paired
 * computer are read by another part: its block and the ones below it are not as high.
 */
const WITHOUT_LINES = new Set(["s3", "s4"]);
const placesOf = (blocks) =>
  blocks.map(({ step, look, x, y, width, height }) =>
    WITHOUT_LINES.has(step) ? { step, look, x, width } : { step, look, x, y, width, height },
  );

/** Every colour a part of an element is drawn in that is no grey, as `r g b`. */
const coloursOf = (locator) =>
  locator.evaluate((own) => {
    const found = new Set();
    // The mark of an agent has the colours of its maker.
    const all = [own, ...own.querySelectorAll("*")].filter((one) => !one.closest(".kit-ags"));
    for (const one of all) {
      const style = getComputedStyle(one);
      const said = [style.color, style.backgroundColor, style.boxShadow, style.borderColor];
      if (one instanceof SVGElement) said.push(style.fill, style.stroke);
      for (const [, r, g, b, a] of said
        .join(" ")
        .matchAll(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/g)) {
        const [low, high] = [Math.min(r, g, b), Math.max(r, g, b)];
        if (a !== "0" && high - low > 40) found.add(`${r} ${g} ${b}`);
      }
    }
    return [...found];
  });

describe("a step of a conversation there", { concurrency: 2 }, () => {
  test("stands where it would here, waits as it would here and has the name of its computer", async () => {
    let here;
    await withBench(harness, { scene: SCENE }, async (_, page) => {
      here = await blocksOf(page);
      assert.equal(await page.locator(".where").count(), 0);
    });
    await withFar(harness, { scene: SCENE, moves: MOVES }, async (view, page) => {
      assert.deepEqual(placesOf(await blocksOf(page)), placesOf(here));
      for (const step of ["b1", "b2", "b3", "s1", "s2", "s3"])
        assert.equal(await block(page, step).locator(".where").count(), 1, step);
      for (const step of ["c1", "c2", "c3", "d1", "b4", "s4"])
        assert.equal(await block(page, step).locator(".where").count(), 0, step);
      assert.equal(await block(page, "b3").locator(".cv-pin").innerText(), "1");
      assert.match(await block(page, "b3").innerText(), /Waiting 2 min/);
      await holdCursors(page);
      // The request there has a card beside the canvas, which is pale in its first moment.
      await page.waitForTimeout(STILL);
      assert.deepEqual(await measure(page, { within: ".cv" }), []);
      // The canvas needs no more of it than what the person was asked.
      const asked = (await askedOf(view, "app.events")).filter(([computer]) => computer !== null);
      assert.deepEqual(asked, [[NAS.ref, { project: THERE, kinds: ["wait"], limit: 1000 }]]);
    });
  });

  test("the pill of the conversation that is followed names its computer once", () =>
    withFar(harness, { scene: SCENE, moves: MOVES }, async (_, page) => {
      const pill = page.locator(".cv-follow");
      await pill.waitFor();
      assert.deepEqual(await pill.locator(".where-name").allInnerTexts(), ["nas"]);
    }));

  test("stays without a colour while its computer is away, and still opens", () =>
    withFar(harness, { scene: SCENE, moves: MOVES }, async (view, page) => {
      assert.ok((await coloursOf(block(page, "b3"))).length > 0);
      assert.ok((await coloursOf(block(page, "s3"))).length > 0);
      assert.equal(await page.locator(".cv-cursor").count(), 3);
      await computersAre(view, AWAY);
      await page.locator(".cv-mute").first().waitFor();
      await page.waitForTimeout(400);
      assert.deepEqual(await coloursOf(block(page, "b3")), []);
      assert.deepEqual(await coloursOf(block(page, "s3")), []);
      assert.equal(await block(page, "b3").locator(".cv-pin").innerText(), "1");
      // The cursor of the conversation that is here is the only one left, and nothing runs at the others.
      assert.equal(await page.locator(".cv-cursor").count(), 1);
      assert.equal(await block(page, "s3").locator(".cv-beam").count(), 0);
      assert.equal(await page.locator(".cv-flow").count(), 1);
      await block(page, "s3").click();
      await page.locator(".cv-pop").waitFor();
      await block(page, "s3").click();
      await page.locator(".cv-pop").waitFor({ state: "detached" });
      await holdCursors(page);
      assert.deepEqual(await measure(page, { within: ".cv-world", quiet: DIMMED }), []);
    }));
});

describe("the other levels", { concurrency: 2 }, () => {
  const levels = { 25: "lite-zoom-25", 60: "lite-zoom-60", 200: "lite-zoom-200" };
  test("25 %: a feature that waits for a computer that is away is not yellow", () =>
    withFar(harness, { scene: levels[25], moves: MOVES }, async (view, page) => {
      const card = page.locator(".cv-l-card.cv-l-waits").filter({ hasText: "월 예산 한도" });
      assert.ok((await coloursOf(card)).length > 0);
      const number = await card.locator(".cd-pin").innerText();
      await computersAre(view, AWAY);
      await page.locator(".cv-l-mute").first().waitFor();
      assert.deepEqual(await coloursOf(card), []);
      assert.equal(await card.locator(".cd-pin").innerText(), number);
    }));

  test("60 %: its steps have no colour while it is away", () =>
    withFar(harness, { scene: levels[60], moves: MOVES }, async (view, page) => {
      const mark = page.locator('.cv-l-step[data-step="s3"]');
      assert.ok((await coloursOf(mark)).length > 0);
      await computersAre(view, AWAY);
      await page.locator(".cv-l-mute").first().waitFor();
      assert.deepEqual(await coloursOf(mark), []);
    }));

  test("200 %: a step has the name of its computer, and nobody is asked for its files", () =>
    withFar(harness, { scene: levels[200], moves: MOVES }, async (view, page) => {
      const deep = page.locator('.cv-l-deep[data-step="s3"]');
      assert.equal(await deep.locator(".where").innerText(), "nas");
      const asked = await askedOf(view, "changes.file");
      assert.deepEqual(
        asked.filter(([computer, { scope }]) => computer || /^step:[bs]/.test(scope.task ?? "")),
        [],
      );
      // It comes to the middle of the board.
      await page.evaluate(async () =>
        (await window.harness.app.canvas()).useCanvas.getState().set({ focus: "s3", place: null }),
      );
      await page.locator('.cv-l-middle[data-step="s3"]').waitFor();
      await page.waitForTimeout(500);
      const within = '.cv-l-world [data-step="s3"]';
      assert.deepEqual(await measure(page, { within }), []);
      await computersAre(view, AWAY);
      await page.locator(".cv-l-mute").first().waitFor();
      assert.deepEqual(await coloursOf(deep.locator(".cv-l-title")), []);
      assert.deepEqual(await measure(page, { within, quiet: DIMMED }), []);
    }));
});
