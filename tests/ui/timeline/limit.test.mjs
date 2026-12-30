// A step whose conversation is at a usage limit, on the timeline (docs/inside.md section 10,
// docs/canvas-timeline.md section 13): the tabs `Step` and `Plan`, the row of the agents, the page of the
// step, the line of its conversation, and the bar below the large timeline. Two conversations are at a
// limit: one was asked for on its step before, the other one worked.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { settled, withBench } from "../bench/open.ts";
import { openHarness } from "../harness.ts";
import { measure } from "../measure.ts";
import { SIZES } from "../narrowtime/open.ts";
import { CLAUDE, CODEX, nowAt, reached } from "../story/limit.ts";
import { choose, withWide } from "../wide/open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const STEPS = { claude: "b3", codex: "s3" };
/** On this one another agent works on. */
const OTHER = "d1";
const { options: LIMIT, limit, events } = reached("pro-now", { calls: [CLAUDE, CODEX] });
const WIDE = { width: 1280, height: 900 };
const SAID = {
  en: { word: "Usage limit reached" },
  ko: { word: "사용량 한도 도달" },
};
const LOOKS = [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
];
const textOf = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const mark = (own) => own.locator('.kit-sti[data-state="limit"]');

describe("a step whose conversation is at a usage limit", { concurrency: 4 }, () => {
  for (const [language, theme] of LOOKS) {
    const { word } = SAID[language];
    const look = `${language}, ${theme}`;
    const options = { ...LIMIT, language, theme, size: WIDE };

    test(`the tabs Step and Plan and the row of the agents say it, ${look}`, () =>
      withBench(harness, options, async (view, page) => {
        for (const id of Object.values(STEPS)) {
          await choose(page, { step: id, right: "step" });
          const line = page.locator(".tl-right .tl-back");
          await line.filter({ hasText: word }).waitFor();
          assert.equal(await mark(line).count(), 1);
          await settled(view);
          assert.deepEqual(await measure(page, { within: ".tl-right", quiet: ":disabled" }), []);
        }
        await choose(page, { step: OTHER, right: "step" });
        await page.locator(".tl-right .tl-back").waitFor({ state: "detached" });

        await choose(page, { step: null, right: "plan" });
        await page.locator(".tl-pl").first().waitFor();
        await settled(view);
        const rows = page.locator('.tl-pl:has([data-state="limit"])');
        assert.equal(await rows.count(), 2);
        for (const row of await rows.all()) {
          assert.equal(await textOf(row.locator("em")), word);
          assert.match(await row.ariaSnapshot(), new RegExp(`button "${word} .+"`));
        }
        assert.deepEqual(await measure(page, { within: ".tl-right" }), []);
        // Codex has a request of its work in copies, which goes before.
        const agents = page.locator(".tl-sbar").getByRole("button");
        assert.equal(await textOf(agents.first()), `Claude ${word}`);
        assert.equal(await agents.filter({ hasText: word }).count(), 1);
        assert.deepEqual(await measure(page, { within: ".tl-sbar" }), []);
      }));

    test(`the page of the step says it with the time and the conversation, ${look}`, async () => {
      for (const size of [WIDE, SIZES.least])
        await withBench(harness, { ...options, size }, async (view, page) => {
          await choose(page, { step: STEPS.codex, page: "step" });
          await page.locator(".tl-step-clip").first().waitFor();
          await settled(view);
          const head = page.locator(".tl-step-head");
          assert.ok((await textOf(head)).includes(word), await textOf(head));
          assert.ok((await mark(head).count()) > 0);
          assert.deepEqual(await measure(page, { within: ".tl-step-head" }), []);
          // The bar below it says whom the window follows, and the word where there is room for it.
          const foot = page.locator(".tl-foot");
          const own = foot.locator(".say-mark");
          assert.equal(await own.isVisible(), size === WIDE);
          if (size === WIDE) {
            const box = await own.boundingBox();
            assert.ok(box.x + box.width <= size.width);
          }
          assert.ok(
            (await foot.locator(".tl-following").boundingBox()).width > 60,
            "the name stays",
          );
          assert.deepEqual(await measure(page, { within: ".tl-foot" }), []);
        });
    });

    test(`the bar below the large timeline says it of the conversation, ${look}`, () =>
      withWide(harness, options, async (_view, page) => {
        const own = page.locator(".say-mark").filter({ hasText: word });
        assert.equal(await own.count(), 1);
        assert.ok(await own.isVisible());
        const box = await own.boundingBox();
        const name = await page.locator(".tl-wide-follow").boundingBox();
        assert.ok(box.x >= name.x + name.width, "it stands behind the name");
        assert.deepEqual(await measure(page, { within: `*:has(> .tl-wide-follow)` }), []);
      }));
  }

  test("the step loses it when its conversation goes on, and at an earlier moment", () =>
    withBench(harness, { ...LIMIT, size: WIDE }, async (view, page) => {
      await choose(page, { step: STEPS.codex, right: "step" });
      const line = page.locator(".tl-right .tl-back");
      await line.waitFor();
      await choose(page, { at: limit.at - 60_000 });
      await line.waitFor({ state: "detached" });
      await choose(page, { at: null });
      await line.waitFor();
      const { calls } = await page.evaluate(() => window.harness.sample.state);
      await view.put(nowAt(calls, [CLAUDE, CODEX], null));
      await line.waitFor({ state: "detached" });
      await choose(page, { right: "plan" });
      await page.locator(".tl-pl").first().waitFor();
      assert.equal(await page.locator('[data-state="limit"]').count(), 0);
      assert.ok(!(await textOf(page.locator("#root"))).includes(SAID.en.word));
    }));
});
