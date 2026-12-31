// What a conversation of a paired computer did on the timeline (docs/canvas-timeline.md section 15.2):
// its track with the name of its computer, its words and the output of its commands from the host there,
// and what stays of them while that computer is away.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { settled, withBench } from "../bench/open.ts";
import { openHarness } from "../harness.ts";
import { measure } from "../measure.ts";
import { isKnown, QUIET } from "../bench/words.ts";
import { momentOf, time } from "../story/engine.ts";
import { callOf, eventsOf } from "../story/events.ts";
import {
  askedOf,
  computersAre,
  DIMMED,
  happensOn,
  HERE,
  NAS,
  STUDIO,
  THERE,
  withFar,
  wordsOn,
} from "./there.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const SCENE = "pro-now";
/** The conversation of the feature that is made faster, whose command goes on. */
const MOVES = [{ on: NAS, convs: ["t2"] }];
const away = (computer) => ({ ...computer, state: "away" });
const story = eventsOf(momentOf(SCENE)).map(({ event }) => event);
/** What that conversation did, by the IDs its own host gives. */
const did = story
  .filter(({ call }) => call === callOf("t2"))
  .map((event, index) => ({ ...event, id: index + 1 }));

/** What is wrong with the workbench, but for what the reference has so (bench/words.ts). */
const flaws = async (page) => {
  const found = await measure(page, { within: ".tl-bench", quiet: `${QUIET}, ${DIMMED}` });
  // The words of a mark of a paired computer end with where that is.
  return found.filter(
    (one) => !isKnown({ ...one, what: one.what.replace(/, On .+$/, "") }, "dark"),
  );
};

const choose = (page, change) =>
  page.evaluate(async (change) => {
    (await window.harness.app.timeline()).useTimeline.getState().set(change);
  }, change);

/** Where the clips of the board stand, and whose colour they have. */
const clipsOf = (page) =>
  page.locator("[data-clip]").evaluateAll((all) =>
    all.map((one) => {
      const { x, y, width, height } = one.getBoundingClientRect();
      const colour = [...one.classList].filter((name) => name.startsWith("kit-of-"));
      return { look: one.dataset.look, step: one.dataset.step, colour, x, y, width, height };
    }),
  );
const heads = (page) => page.locator(".tl-head").filter({ has: page.locator(".where") });
const ofNas = (page) => page.locator('[data-clip][aria-label*="nas"]');

describe("the track of a conversation there", { concurrency: 2 }, () => {
  test("has the clips it would have here, and the name of its computer", async () => {
    let here;
    await withBench(harness, { scene: SCENE }, async (_, page) => {
      here = await clipsOf(page);
      assert.equal(await page.locator(".where").count(), 0);
    });
    await withFar(harness, { scene: SCENE, moves: MOVES }, async (view, page) => {
      assert.deepEqual(await clipsOf(page), here);
      assert.deepEqual(await heads(page).locator(".where").allInnerTexts(), ["nas"]);
      assert.ok((await ofNas(page).count()) > 0);
      // Each clip of work that names the computer is one of a step of that conversation.
      const steps = await ofNas(page).evaluateAll((all) =>
        all.flatMap(({ dataset }) => (dataset.look === "ahead" ? [] : [dataset.step])),
      );
      const own = new Set(did.map(({ step }) => step));
      assert.deepEqual(
        steps.filter((step) => step && !own.has(step)),
        [],
      );
      assert.deepEqual(await flaws(page), []);
      // Its events were read there, by the project of that host.
      const asked = (await askedOf(view, "app.events")).filter(([computer]) => computer !== null);
      assert.ok(asked.length > 0);
      for (const [computer, { project }] of asked)
        assert.deepEqual([computer, project], [NAS.ref, THERE]);
    });
  });

  test("of two computers stand apart, each with its own name", () =>
    withFar(
      harness,
      {
        scene: SCENE,
        moves: [...MOVES, { on: STUDIO, convs: ["t5"] }],
      },
      async (_, page) => {
        const names = await heads(page).locator(".where").allInnerTexts();
        assert.deepEqual(names.toSorted(), ["nas", "studio"]);
        assert.ok((await page.locator('[data-clip][aria-label*="On studio"]').count()) > 0);
      },
    ));

  test("goes on with the news of its computer, and nobody else is asked", () =>
    withFar(harness, { scene: SCENE, moves: MOVES }, async (view, page) => {
      const before = await askedOf(view, "app.events");
      const running = did.find(({ kind, until }) => kind === "run" && until === null);
      const now = time(momentOf(SCENE).heard);
      await happensOn(view, NAS, [{ ...running, until: now, ok: true }]);
      await settled(view);
      const news = (await askedOf(view, "app.events")).slice(before.length);
      assert.deepEqual(news, [[NAS.ref, { project: THERE, after: 700, limit: 5000 }]]);
    }));
});

describe("what it said and what its commands wrote", { concurrency: 2 }, () => {
  test("is read from its computer with the IDs of its host", () =>
    withFar(harness, { scene: SCENE, moves: MOVES }, async (view, page) => {
      const [said] = did.filter(({ kind }) => kind === "message");
      assert.deepEqual(await askedOf(view, "app.words"), []);
      await choose(page, { page: "step", step: said.step });
      await page.getByText(`“${wordsOn(NAS, said.text.text)}”`, { exact: true }).waitFor();
      const asked = await askedOf(view, "app.words");
      const there = asked.filter(([computer]) => computer !== null);
      assert.ok(there.length > 0);
      const known = new Set(did.map(({ id }) => id));
      for (const [computer, { project, events }] of there) {
        assert.deepEqual([computer, project], [NAS.ref, THERE]);
        assert.deepEqual(
          events.filter((id) => !known.has(id)),
          [],
        );
      }
      // The host of this computer is asked for its own events alone.
      for (const [computer, { project, events }] of asked)
        if (computer === null) {
          assert.equal(project, HERE);
          assert.deepEqual(
            events.filter((id) => id > story.length),
            [],
          );
        }
    }));

  test("is shown below a command that names its computer", () =>
    withFar(harness, { scene: SCENE, moves: MOVES }, async (view, page) => {
      const running = did.find(({ kind, until }) => kind === "run" && until === null);
      await choose(page, { right: "step", step: running.step });
      const row = page.locator(".tl-right .out-row");
      assert.equal(await row.locator(".where").innerText(), "nas");
      await row.click();
      await page.getByText("53 tests passed on nas").waitFor();
      assert.deepEqual(await askedOf(view, "app.output"), [
        [NAS.ref, { project: THERE, event: running.id }],
      ]);
      assert.deepEqual(await flaws(page), []);
    }));
});

describe("while its computer is away", { concurrency: 2 }, () => {
  test("its track stays without a colour, and nothing on it can be pressed", () =>
    withFar(harness, { scene: SCENE, moves: MOVES }, async (view, page) => {
      const before = await clipsOf(page);
      const count = await ofNas(page).count();
      const asked = (await askedOf(view, "app.events")).length;
      await computersAre(view, [away(NAS)]);
      await page.locator(".tl-clip-mute").first().waitFor();
      assert.equal(await ofNas(page).count(), count);
      const muted = await ofNas(page).evaluateAll((all) =>
        all.map((one) => [
          one.className.includes("kit-of-"),
          one.getAttribute("role"),
          one.tabIndex,
        ]),
      );
      for (const one of muted) assert.deepEqual(one, [false, "img", -1]);
      assert.equal((await clipsOf(page)).length, before.length);
      assert.equal(await heads(page).locator(".where[data-away]").count(), 1);
      // A press on it opens nothing.
      const step = () =>
        page.evaluate(
          async () => (await window.harness.app.timeline()).useTimeline.getState().step,
        );
      const was = await step();
      await ofNas(page).first().click({ force: true });
      assert.equal(await step(), was);
      assert.equal((await askedOf(view, "app.events")).length, asked);
      assert.deepEqual(await flaws(page), []);
    }));

  test("what was read of its words and its output stays, and is asked for again after that", () =>
    withFar(harness, { scene: SCENE, moves: MOVES }, async (view, page) => {
      const running = did.find(({ kind, until }) => kind === "run" && until === null);
      await choose(page, { right: "step", step: running.step });
      const row = page.locator(".tl-right .out-row");
      await row.click();
      await page.getByText("53 tests passed on nas").waitFor();
      await computersAre(view, [away(NAS)]);
      await page.locator(".tl-right .out-row:disabled").waitFor();
      assert.ok(await page.getByText("53 tests passed on nas").isVisible());
      assert.equal((await askedOf(view, "app.output")).length, 1);
      await computersAre(view, [NAS]);
      await page.locator(".tl-right .out-row:enabled").waitFor();
      await settled(view);
      assert.deepEqual(
        (await askedOf(view, "app.output")).map(([computer]) => computer),
        [NAS.ref, NAS.ref],
      );
    }));

  test("its track goes when it is paired no more", () =>
    withFar(harness, { scene: SCENE, moves: MOVES }, async (view, page) => {
      assert.ok((await ofNas(page).count()) > 0);
      await computersAre(view, []);
      await page.waitForFunction(
        () => !document.querySelector(".tl-board .where, .tl-head .where"),
      );
      assert.equal(await ofNas(page).count(), 0);
    }));
});

/**
 * A picture of what the page shows, whatever happened on the way there. The buttons of a card answer
 * only a moment after it appeared (ui/cards/use.ts), and they are drawn paler until then. And the
 * browser leaves the edge of a letter as an earlier paint had it, so two pages that show the same can
 * differ by a pixel there. The page is painted anew once the buttons answer, and its picture is the
 * one that stays.
 */
async function pictureOf(page) {
  await page.locator("button:enabled", { hasText: "Allow once" }).first().waitFor();
  const show = (visibility) =>
    page.evaluate((visibility) => {
      document.documentElement.style.visibility = visibility;
    }, visibility);
  await show("hidden");
  // A picture needs a frame: this one is of the empty page.
  await page.screenshot();
  await show("");
  let last = await page.screenshot();
  for (let tries = 0; tries < 20; tries++) {
    await page.waitForTimeout(150);
    const next = await page.screenshot();
    if (next.equals(last)) return next;
    last = next;
  }
  throw new Error("The picture of the page never stays the same");
}

test("a paired computer without the repository leaves every pixel as it was", async () => {
  const pictures = [];
  for (const change of [
    undefined,
    (sample) => {
      const state = { ...sample.state, projects: [], calls: [], requests: [] };
      const there = { computer: NAS, state, plans: {}, answers: {}, events: {}, stored: {} };
      sample.far = {
        self: { computer: "h-00000000000000ff", name: "laptop" },
        computers: [{ ...there, words: {}, outputs: {}, has: [] }],
      };
    },
  ])
    await withBench(harness, { scene: SCENE, change }, async (_, page) => {
      pictures.push(await pictureOf(page));
    });
  assert.ok(pictures[0].equals(pictures[1]));
});
