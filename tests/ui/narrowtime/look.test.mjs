// The narrow timeline as it stands (SPEC.md chapter 12): it opens without an error and without a text
// that is cut or covered, and its columns, its line and its cards are where the reference has them.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { box, boxes, drawn, HERE, piece, SIZES, withTime } from "./open.ts";

let harness;
before(async () => void (harness = await openHarness()));
after(() => harness.close());

const near = (is, asked, by = 0.6) =>
  assert.ok(Math.abs(is - asked) <= by, `${is} is not ${asked}`);
const heads = (page) =>
  page
    .locator(".tl-n-heads > b")
    .evaluateAll((all) => all.map((one) => [...one.children].map((part) => part.textContent)));
const PERCENTS = ["47%", "43%", "61%", "62%"];
/** What is dimmed on purpose: what began later, and the work on a dropped step. */
const QUIET = ".tl-n-pale, .tl-n-faint, :disabled, [aria-disabled='true']";

describe("the narrow timeline", { concurrency: 3 }, () => {
  for (const [name, size] of Object.entries(SIZES))
    for (const language of ["ko", "en"])
      for (const theme of ["light", "dark"])
        test(`can be read in ${language}, ${theme}, at ${size.width} (${name})`, () =>
          withTime(harness, { size, language, theme }, async (page) => {
            const texts = await page.locator(".tl-n").innerText();
            assert.doesNotMatch(texts, /board\.|time\.|undefined|NaN|\{/);
            // From the top to the bottom, a window at a time.
            const { all, high } = await page
              .locator(".tl-n")
              .evaluate((one) => ({ all: one.scrollHeight, high: one.clientHeight }));
            for (let top = 0; top < all; top += high - 100) {
              await page.locator(".tl-n").evaluate((one, top) => (one.scrollTop = top), top);
              await drawn(page);
              assert.deepEqual(await measure(page, { within: ".tl-n", quiet: QUIET }), []);
            }
          }));

  test("has a name and a ring at everything that can be pressed", () =>
    withTime(harness, {}, async (page) =>
      assert.deepEqual(await measureControls(page, { within: ".tl-n" }), []),
    ));

  test("can be read at an earlier moment, without the host, and after the plan changed", async () => {
    for (const scene of ["pro-rewind", "pro-offline", "pro-change", "pro-ended", "pro-end"])
      await withTime(harness, { scene, language: "en", size: SIZES.least }, async (page) =>
        assert.deepEqual(await measure(page, { within: ".tl-n", quiet: QUIET }), [], scene),
      );
  });

  for (const [name, size, at, wide] of [
    ["usual", SIZES.usual, [78, 166, 254, 342], 68],
    ["least", SIZES.least, [78, 150, 222, 294], 52],
  ])
    test(`has a column for each feature in the ${name} window, and nothing outside`, () =>
      withTime(harness, { size, language: "ko" }, async (page) => {
        assert.deepEqual(await heads(page), [
          ["월 예산 한도", PERCENTS[0]],
          ["사용 설명", PERCENTS[1]],
          ["CSV 가져오기", PERCENTS[2]],
          ["보고서 속도", PERCENTS[3]],
        ]);
        assert.deepEqual(
          (await boxes(page, ".tl-n-heads > b")).map(({ x }) => x),
          at,
        );
        for (const [i, step] of ["b2", "d1", "c4", "s2"].entries()) {
          const { x, width } = await box(page, `[data-piece][data-step="${step}"]`);
          assert.deepEqual([x, width], [at[i], wide], step);
        }
        const { scrollWidth, clientWidth } = await page
          .locator(".tl-n")
          .evaluate(({ scrollWidth, clientWidth }) => ({ scrollWidth, clientWidth }));
        assert.equal(scrollWidth, clientWidth);
        // The heads stay while the rest scrolls.
        const before = await box(page, ".tl-n-heads");
        await page.mouse.move(200, 400);
        await page.mouse.wheel(0, 300);
        await drawn(page);
        assert.deepEqual(await box(page, ".tl-n-heads"), before);
      }));

  test("halves the column where two conversations worked at once, and only there", () =>
    withTime(harness, {}, async (page) => {
      const [first, second] = [await box(page, piece("c1")), await box(page, piece("c2"))];
      assert.deepEqual([first.x, first.width], [254, 32]);
      assert.deepEqual([second.x, second.width], [289, 32]);
      const { x, width } = await box(page, piece("c3", "asks"));
      assert.deepEqual([x, width], [254, 68]);
    }));

  test("draws a minute as 12.65 px, in the colours of the agents", () =>
    withTime(harness, {}, async (page) => {
      // From 14:15 to 14:26.
      const { height } = await box(page, piece("s2"));
      near(height, 11 * 12.65 - 2, 0.1);
      const colour = (step) =>
        page.locator(piece(step)).evaluate((one) => getComputedStyle(one).backgroundColor);
      assert.equal(await colour("b1"), await colour("c2"));
      assert.equal(await colour("c1"), await colour("s2"));
      assert.equal(new Set([await colour("b1"), await colour("c1"), await colour("d1")]).size, 3);
    }));

  test("has the line 38 % below the top, and the cards right below it", () =>
    withTime(harness, { language: "en" }, async (page) => {
      const view = await box(page, ".tl-n");
      const line = await box(page, ".tl-n-line");
      near(line.y, view.y + view.height * 0.38, 1);
      assert.equal(line.width, 424);
      const cards = page.locator(".tl-n .cd-card");
      assert.deepEqual(await cards.getByRole("heading").allInnerTexts(), [
        "Install date-fns?",
        "What should 03/04/2026 give?",
      ]);
      const first = await box(page, ".tl-n .cd-card");
      near(first.y - line.y - line.height, 18);
      // What is expected goes on below them and the request of the other project.
      const other = await box(page, ".tl-n-other");
      const ahead = await box(page, piece("b3", "ahead"));
      assert.ok(first.y < other.y && other.y + other.height < ahead.y);
      for (const name of ["Allow once", "Always", "Deny", "Codex: April 3", "Claude Code: March 4"])
        assert.ok(await cards.getByRole("button", { name, exact: true }).isEnabled(), name);
    }));

  test("leaves out the times near the line", () =>
    withTime(harness, {}, async (page) => {
      const times = await page.locator(".tl-n-tick").allInnerTexts();
      // It is 14:31, and 14:30 is 13 px from it.
      assert.ok(times.includes("14:25") && times.includes("14:35"));
      assert.ok(!times.includes("14:30"));
      assert.equal(await page.locator(".tl-n-line").innerText(), "14:31");
    }));

  test("draws the work on a dropped step pale, and nothing for the rest of it", () =>
    withTime(harness, { scene: "pro-change" }, async (page) => {
      const own = page.locator('[data-piece][data-step="s4"]');
      assert.deepEqual(await own.evaluateAll((all) => all.map((one) => one.dataset.look)), [
        "work",
      ]);
      assert.equal(await own.evaluate((one) => getComputedStyle(one).opacity), "0.5");
      assert.equal(await page.locator(piece("s5", "ahead")).count(), 1);
    }));

  test("has no piece below the line when every step is done", () =>
    withTime(harness, { scene: "pro-end" }, async (page) => {
      const { y } = await box(page, ".tl-n-line");
      const all = await boxes(page, "[data-piece]");
      assert.ok(all.length > 10);
      assert.ok(all.every((one) => one.y + one.height <= y));
      assert.equal(await page.locator(".tl-n-done").count(), 0);
    }));

  test("says when the plan is expected to be done", () =>
    withTime(harness, { scene: "pro-work", language: "ko" }, async (page) =>
      assert.equal(await page.locator(".tl-n-done").textContent(), "0.4 완료 14:51"),
    ));

  test("without a plan has a column for each conversation", () =>
    withTime(
      harness,
      { language: "en", change: (sample) => void (sample.plans[HERE] = null) },
      async (page) => {
        const all = await heads(page);
        assert.ok(all.length > 1);
        for (const [name, agent] of all) {
          assert.notEqual(name, "");
          assert.match(agent, /^(Claude|Codex|Cursor)$/);
        }
        assert.equal(await page.locator('[data-look="ahead"]').count(), 0);
        assert.equal(await page.locator(".tl-n .cd-card").count(), 2);
      },
    ));

  test("scrolls sideways under the same heads when the features do not fit", () =>
    withTime(
      harness,
      {
        size: SIZES.least,
        change: ({ plans }) => {
          const plan = plans[HERE];
          for (const i of [1, 2, 3, 4])
            plan.features.push({
              ...plan.features[0],
              ...{ id: `more-${i}`, name: `More ${i}`, order: 90 + i },
            });
        },
      },
      async (page) => {
        const [first] = await boxes(page, ".tl-n-heads > b");
        const line = await box(page, ".tl-n-line > span");
        const time = await box(page, ".tl-n-tick > span");
        await page.locator(".tl-n").evaluate((one) => (one.scrollLeft = 5000));
        await drawn(page);
        const all = await boxes(page, ".tl-n-heads > b");
        assert.equal(all.length, 8);
        assert.ok(all[0].x < first.x);
        const last = all.at(-1);
        assert.ok(last.x + 48 <= 360, `${last.x}`);
        // A head stands above its column, and the times and the cards stay.
        const own = await box(page, piece("s2"));
        near(own.x, all[3].x);
        assert.equal((await box(page, ".tl-n-line > span")).x, line.x);
        assert.equal((await box(page, ".tl-n-tick > span")).x, time.x);
        assert.equal((await box(page, ".tl-n-strip")).x, 0);
        assert.deepEqual(await measure(page, { within: ".tl-n", quiet: QUIET }), []);
      },
    ));
});
