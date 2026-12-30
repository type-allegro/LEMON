// The other levels of the zoom (docs/canvas-timeline.md section 12): the scenes of the reference open
// without an error in both languages and both kinds of brightness, no text is cut or covered, and
// each level says what it has to.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { measure, measureControls } from "../measure.ts";
import { card, choose, levels, ORDER, step } from "./window.mjs";
import { PROJECT, settled } from "../canvas/window.mjs";

const inLevel = levels();
const OWN = { within: ".cv-l-world" };
/** So large that all of the plan at 200 % is beside the panel. */
const WALL = { width: 5300, height: 1720 };
const said = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const all = (locator) => locator.evaluateAll((them) => them.map((one) => one.textContent.trim()));

/** Parts of a block at 200 % that stand out of it, and blocks that touch each other. */
const faults = (page) =>
  page.evaluate(() => {
    const blocks = [...document.querySelectorAll(".cv-l-deep")];
    const boxes = blocks.map((one) => one.getBoundingClientRect());
    return blocks.flatMap((one, i) => [
      ...[...one.children]
        .filter((part) => !part.matches("button, .cv-l-pin"))
        .filter((part) => part.getBoundingClientRect().bottom > boxes[i].bottom - 21)
        .map((part) => `${part.className} stands out of ${one.dataset.step}`),
      ...blocks
        .slice(i + 1)
        .filter((_, k) => {
          const [a, b] = [boxes[i], boxes[i + 1 + k]];
          return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        })
        .map((other) => `${one.dataset.step} touches ${other.dataset.step}`),
    ]);
  });

describe("the scenes", { concurrency: 5 }, () => {
  for (const language of ["ko", "en"])
    for (const theme of ["light", "dark"]) {
      const open = (scene, use, size) => inLevel({ scene, language, theme, size }, use);
      const of = `${language}, ${theme}`;

      for (const scene of ["lite-zoom-25", "lite-zoom-60"])
        test(`${scene}, ${of}: nothing is cut or covered, and each part has a name and its focus`, () =>
          open(scene, async (page) => {
            assert.deepEqual(await measure(page, OWN), []);
            assert.deepEqual(await measureControls(page, OWN), []);
          }));

      test(`lite-zoom-200, ${of}: the step it is about is in view with all it says`, () =>
        open("lite-zoom-200", async (page) => {
          const within = '.cv-l-world [data-step="b2"]';
          assert.deepEqual(await measure(page, { within }), []);
          assert.deepEqual(await measureControls(page, { within }), []);
        }));

      test(`lite-zoom-200, ${of}: no text of the whole plan is cut or covered`, () =>
        open(
          "lite-zoom-200",
          async (page) => {
            await choose(page, { place: { x: 60, y: 120 } });
            assert.deepEqual(await faults(page), []);
            assert.deepEqual(await measure(page, OWN), []);
          },
          WALL,
        ));
    }
});

describe("25 %", { concurrency: 4 }, () => {
  test("has a card for each feature with its percentage, its state and its request", () =>
    inLevel({ scene: "lite-zoom-25", language: "ko" }, async (page) => {
      const cards = page.locator(".cv-l-card");
      assert.deepEqual(await cards.evaluateAll((them) => them.map((one) => one.dataset.feature)), [
        ...["bud", "doc", "csv", "spd"],
      ]);
      assert.deepEqual(await all(cards.locator("> b")), ["47%", "43%", "61%", "62%"]);
      const names = ["월 예산 한도", "사용 설명", "CSV 가져오기", "보고서 속도"];
      assert.deepEqual(await all(cards.locator(".cv-l-name")), names);
      for (const [i, end] of [
        ...["답 대기 1번 요청", "진행 중", "답 대기 2번 요청", "진행 중"].entries(),
      ])
        assert.ok((await cards.nth(i).ariaSnapshot()).includes(end), `${names[i]}: ${end}`);
      assert.equal(await page.locator(".cv-l-card.cv-l-waits").count(), 2);
      const { width, height } = await card(page, "bud").boundingBox();
      assert.deepEqual([width, height], [146, 150]);
    }));

  test("has the end in yellow with its number while the result waits to be applied", () =>
    inLevel(
      { scene: "lite-apply", choice: { page: null, zoom: 25, place: null } },
      async (page) => {
        const end = page.locator(".cv-l-bar.cv-l-waits");
        assert.equal((await end.boundingBox()).width, 80);
        assert.match(await said(end), /^Apply .+ to main ?Request 1 ?1$/);
        assert.deepEqual(await measure(page, OWN), []);
      },
    ));

  test("says in words what the bars stand for", () =>
    inLevel({ scene: "lite-zoom-25" }, async (page) => {
      const names = await page
        .locator(".cv-l-bar")
        .evaluateAll((them) => them.map((one) => one.getAttribute("aria-label")));
      assert.equal(names.length, 2);
      assert.match(names[1], /^expense-cli, Ends around \d\d:\d\d$/);
    }));
});

describe("60 %", () => {
  test("names the steps that are worked on or wait, and has a grey bar for the others", () =>
    inLevel({ scene: "lite-zoom-60", language: "ko" }, async (page) => {
      const steps = page.locator(".cv-l-step");
      const ids = await steps.evaluateAll((them) => them.map((one) => one.dataset.step).join(" "));
      assert.equal(ids, ORDER);
      const named = await steps.evaluateAll((them) =>
        them.filter((one) => one.querySelector("b")).map((one) => one.dataset.step),
      );
      assert.deepEqual(named, ["b3", "d1", "c3", "s3"]);
      await page.getByRole("button", { name: "한도를 넘으면 알림" }).waitFor();
      assert.deepEqual(await all(page.locator(".cv-l-head > i")), ["47%", "43%", "61%", "62%"]);
    }));
});

describe("200 %", { concurrency: 4 }, () => {
  test("has nine lines at most, and says how many more there are", () =>
    inLevel({ scene: "lite-zoom-200", language: "ko", size: WALL }, async (page) => {
      const rows = await page
        .locator(".cv-l-deep")
        .evaluateAll((them) =>
          them.map((one) => [
            one.dataset.step,
            one.querySelectorAll(".kit-cl:not(.kit-cl-more)").length,
            one.querySelector(".kit-cl-more")?.textContent ?? null,
          ]),
        );
      const of = (id) => rows.find(([step]) => step === id).slice(1);
      assert.ok(rows.every(([, count]) => count <= 9));
      assert.deepEqual(of("b2"), [9, "2줄 더"]);
      // It changed nothing, and it has not begun.
      assert.deepEqual(
        [of("s1"), of("b4")],
        [
          [0, null],
          [0, null],
        ],
      );
    }));

  test("says who changed what and when, its tasks and how its commands went", () =>
    inLevel({ scene: "lite-zoom-200", language: "ko", size: WALL }, async (page) => {
      assert.match(await said(step(page, "b2").locator(".cv-l-when")), /^14:\d\d, add\.mjs$/);
      assert.equal(await step(page, "b2").locator(".cv-l-tasks li").count(), 3);
      assert.equal(
        await said(step(page, "b2").locator(".cv-l-results")),
        "결과 $ npm test 52개 통과",
      );
      const runs = "결과 $ npm run bench 실행 중";
      assert.equal(await said(step(page, "s3").locator(".cv-l-results")), runs);
      // A step to do says what it is going to do, and one that waits what it waits for.
      const todo = "한도 저장, 음수 금액 막기, limit 명령 잇기";
      assert.equal(await said(step(page, "b4").locator(".cv-l-lead")), todo);
      assert.equal(
        await said(step(page, "b3").locator(".cv-l-lead")),
        "패키지 설치 요청 답 대기 2분",
      );
      const two = "03/04/2026 4월 3일 3월 4일 답 대기 1분";
      assert.equal(await said(step(page, "c3").locator(".cv-l-lead")), two);
      assert.equal(await said(step(page, "c3").locator(".cv-l-pin [aria-hidden]")), "2");
    }));

  test("hears of a check that ended, and makes room for it", () =>
    inLevel({ scene: "lite-zoom-200", size: WALL }, async (page, view) => {
      const { now } = await page.evaluate(() => ({ now: window.harness.sample.now }));
      const text = "npm test";
      const before = (await step(page, "d1").boundingBox()).height;
      assert.equal(await step(page, "d1").locator(".cv-l-results").count(), 0);
      await view.happen([
        {
          ...{ id: 9000, at: now - 2000, until: now - 1000, kind: "check", step: "d1", ok: false },
          ...{ call: null, actor: "other", subagent: null, files: [], lines: null, prompt: null },
          text: { code: "event.line", args: { text }, text },
          tests: { passed: 51, total: 52 },
        },
      ]);
      const results = step(page, "d1").locator(".cv-l-results");
      await results.waitFor();
      assert.equal(await said(results), "Result $ npm test Failed, 51 of 52 passed");
      assert.equal((await step(page, "d1").boundingBox()).height, before + 114);
      assert.deepEqual(await faults(page), []);
    }));

  test("has the step it is about in the middle of the room beside the panel", () =>
    inLevel({ scene: "lite-zoom-200" }, async (page) => {
      const { x, y, width, height } = await step(page, "b2").boundingBox();
      assert.equal(width, 720);
      assert.ok(Math.abs(x + width / 2 - (1440 - 338) / 2) <= 1);
      assert.ok(y >= 44 && y + height <= 900);
      assert.equal(await step(page, "b2").locator("[aria-current]").count(), 1);
    }));
});

const LONG = {
  en: "Read the exported statement and match each internationalized transaction to its category",
  ko: "내보낸 거래 내역을 읽고 거래마다 알맞은 분류를 찾아 표에 옮긴 뒤 합계를 다시 확인",
};
const named = (words) => (plan) => {
  plan.title = words;
  for (const feature of plan.features) feature.name = words;
  for (const step of plan.steps) {
    step.name = words;
    if (step.now) step.now = `${words} ${words} ${words}`;
    for (const task of step.tasks) task.name = `${words} ${words}`;
  }
};

describe("long names", { concurrency: 3 }, () => {
  for (const [language, words] of Object.entries(LONG))
    for (const zoom of [25, 60, 200])
      test(`${language}: stay in their places at ${zoom} %`, () =>
        inLevel(
          {
            ...{ scene: `lite-zoom-${zoom}`, language },
            size: zoom === 200 ? WALL : undefined,
            change: ({ plans }) => named(words)(plans[PROJECT]),
          },
          async (page) => {
            if (zoom === 200) await choose(page, { place: { x: 60, y: 120 } });
            assert.deepEqual(await faults(page), []);
            assert.deepEqual(await measure(page, OWN), []);
          },
        ));
});

describe("a host that is away", { concurrency: 3 }, () => {
  for (const zoom of [25, 60, 200])
    test(`leaves the plan as it was at ${zoom} %, without its colour`, () =>
      inLevel(
        { scene: "lite-offline", choice: { zoom, place: null, step: null } },
        async (page, view) => {
          assert.equal(await page.locator(".cv-board[data-away] .cv-l-world").count(), 1);
          const parts = page.locator(zoom === 25 ? ".cv-l-card" : ".cv-l-world [data-step]");
          assert.equal(await parts.count(), zoom === 25 ? 4 : 15);
          const asked = (await view.log()).length;
          await page.locator(".cv-l-world button").first().press("Enter");
          await settled(view);
          assert.equal((await view.log()).length, asked);
        },
      ));
});
