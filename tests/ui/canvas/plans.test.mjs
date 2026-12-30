// Plans that are not those of the story (docs/canvas-timeline.md section 12): one feature, four with
// long names, and steps that all wait. Their blocks stay apart and hold their words.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { measure } from "../measure.ts";
import { PROJECT, settled, TALL, windows } from "./window.mjs";

const inWindow = windows();
const LONG = {
  en: "Read the exported statement and match each internationalized transaction to its category",
  ko: "내보낸 거래 내역을 읽고 거래마다 알맞은 분류를 찾아 표에 옮긴 뒤 합계를 다시 확인",
};

/** Blocks that touch each other, and words that stand out of their block. */
const faults = (page) =>
  page.evaluate(() => {
    const blocks = [...document.querySelectorAll(".cv-block")];
    const boxes = blocks.map((one) => one.getBoundingClientRect());
    const nameOf = (one) => one.dataset.step ?? one.className;
    const touching = blocks.flatMap((one, i) =>
      blocks.slice(i + 1).flatMap((other, k) => {
        const [a, b] = [boxes[i], boxes[i + 1 + k]];
        const isApart =
          a.right + 8 <= b.left ||
          b.right + 8 <= a.left ||
          a.bottom + 8 <= b.top ||
          b.bottom + 8 <= a.top;
        return isApart ? [] : [`${nameOf(one)} touches ${nameOf(other)}`];
      }),
    );
    const over = blocks.flatMap((one, i) =>
      [...one.children].some((part) => {
        const { bottom, right } = part.getBoundingClientRect();
        const isFree = getComputedStyle(part).position === "absolute";
        return !isFree && (bottom > boxes[i].bottom - 4 || right > boxes[i].right);
      })
        ? [`${nameOf(one)} is too small`]
        : [],
    );
    return [...touching, ...over];
  });

const opens = (scene, language, change, size = TALL) =>
  inWindow(
    { scene, language, size, change: ({ plans }) => change(plans[PROJECT]) },
    async (view, page) => {
      await page.locator(".cv-end").waitFor();
      await settled(view);
      assert.deepEqual(await faults(page), []);
      const found = await measure(page, { within: ".cv-world", quiet: ".cv-dropped *" });
      // A plan that is larger than the window is moved to be read.
      assert.deepEqual(
        found.filter(({ kind }) => !["offscreen", "covered"].includes(kind)),
        [],
      );
      assert.deepEqual(view.problems, []);
    },
  );

const only = (feature) => (plan) => {
  plan.features = plan.features.filter(({ id }) => id === feature);
  plan.steps = plan.steps.filter((step) => step.feature === feature);
  const there = new Set(plan.steps.map(({ id }) => id));
  for (const step of plan.steps) step.after = step.after.filter((id) => there.has(id));
};
const named = (language) => (plan) => {
  const words = LONG[language].split(" ");
  plan.title = LONG[language];
  for (const feature of plan.features) feature.name = LONG[language];
  plan.steps.forEach((step, i) => {
    step.name = words.slice(0, 3 + (i % (words.length - 2))).join(" ");
    if (step.now) step.now = LONG[language];
  });
};

for (const language of ["en", "ko"])
  describe(language, { concurrency: 4 }, () => {
    for (const scene of ["lite-now", "lite-change"]) {
      test(`${scene}: one feature`, () => opens(scene, language, only("bud")));
      test(`${scene}: one feature with a dropped step`, () => opens(scene, language, only("spd")));
      test(`${scene}: four features with long names`, () =>
        opens(scene, language, named(language)));
    }
    test("one feature in a small window stands clear of the percentage", () =>
      inWindow(
        {
          ...{ scene: "lite-now", language, size: { width: 720, height: 800 } },
          change: ({ plans }) => only("doc")(plans[PROJECT]),
        },
        async (view, page) => {
          await page.locator(".cv-end").waitFor();
          await settled(view);
          const [percent, plan] = await Promise.all(
            [".cv-percent", ".cv-plan"].map((one) => page.locator(one).boundingBox()),
          );
          assert.ok(percent.x + percent.width < plan.x);
        },
      ));
  });
