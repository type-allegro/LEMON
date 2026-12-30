// A step whose conversation is at a usage limit, on the canvas (docs/inside.md section 10,
// docs/canvas-timeline.md section 12): its block at each level, the card of the step, the cursor of its
// agent, and the list of a narrow window. Two conversations are at a limit: one was asked for on its
// step before, the other one worked.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { choose, step } from "../levels/window.mjs";
import { measure, measureControls } from "../measure.ts";
import { CLAUDE, CODEX, nowAt, reached } from "../story/limit.ts";
import { block, holdCursors, settled, TALL, windows } from "./window.mjs";

const inWindow = windows();
const SCENE = "lite-now";
const STEPS = { claude: "b3", codex: "s3" };
/** On this one another agent works on. */
const OTHER = "d1";
const { options: LIMIT } = reached(SCENE, { calls: [CLAUDE, CODEX] });
const NARROW = { width: 360, height: 900 };
const WORDS = {
  en: { whole: "Usage limit reached", part: "Usage limit" },
  ko: { whole: "사용량 한도 도달", part: "사용량 한도" },
};
const LOOKS = [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
];
const textOf = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const mark = (own) => own.locator('.kit-sti[data-state="limit"]');
const isReadable = async (page, within = ".cv") => {
  await holdCursors(page);
  assert.deepEqual(await measure(page, { within, quiet: ".cv-dropped *" }), []);
  assert.deepEqual(await measureControls(page, { within }), []);
};
/** Opens the plan with everything drawn, at 100 % or at another level. */
const withPlan = (options, choice, run) =>
  inWindow({ ...LIMIT, size: TALL, ...options }, async (view, page) => {
    await page.locator(".cv-end").waitFor();
    if (choice) {
      await choose(page, { place: null, ...choice });
      await page.locator(".cv-l-world").waitFor();
    }
    await settled(view);
    await run(view, page);
    assert.deepEqual(view.problems, []);
  });

describe("a step whose conversation is at a usage limit", { concurrency: 4 }, () => {
  for (const [language, theme] of LOOKS) {
    const { whole, part } = WORDS[language];
    const look = `${language}, ${theme}`;

    test(`its block says so in the place of its state, and the card too, ${look}`, () =>
      withPlan({ language, theme }, null, async (view, page) => {
        for (const id of Object.values(STEPS)) {
          const own = block(page, id);
          await own.getByRole("img", { name: whole, exact: true }).waitFor();
          const line = own.locator(".cv-line > [data-tip]");
          assert.ok([whole, part].includes(await textOf(line)), await textOf(line));
          assert.ok(await line.evaluate((one) => one.scrollWidth <= one.clientWidth), "no dots");
          // Where there is room for a part, the pointer has all of it.
          if ((await textOf(line)) !== whole)
            assert.equal(await line.getAttribute("data-tip"), whole);
          assert.match(await own.ariaSnapshot(), new RegExp(`button ".*${whole}.*"`));
          assert.equal(await own.locator(".cv-beam").count(), 0, "nothing runs around it");
        }
        assert.equal(await mark(block(page, OTHER)).count(), 0);
        assert.equal(await block(page, OTHER).locator(".cv-beam").count(), 1);
        await isReadable(page);
        await block(page, STEPS.codex).click();
        const card = page.locator(".cv-pop");
        await card.getByText(whole).first().waitFor();
        await settled(view);
        assert.deepEqual(await measure(page, { within: ".cv-pop", quiet: ":disabled" }), []);
      }));

    test(`60 % has its mark and says it at the pointer and to a reader, 200 % beside the name, ${look}`, async () => {
      await withPlan({ language, theme }, { zoom: 60 }, async (_view, page) => {
        for (const id of Object.values(STEPS)) {
          const own = step(page, id);
          assert.ok((await own.getAttribute("data-tip")).includes(whole));
          assert.ok((await own.ariaSnapshot()).includes(whole));
          assert.equal(await mark(own).count(), 1);
        }
        await isReadable(page);
      });
      const choice = { zoom: 200, focus: STEPS.codex };
      await withPlan({ language, theme }, choice, async (_view, page) => {
        const own = step(page, STEPS.codex);
        assert.ok((await textOf(own)).includes(whole));
        assert.ok((await mark(own).count()) > 0);
        await holdCursors(page);
        assert.deepEqual(await measure(page, { within: `[data-step="${STEPS.codex}"]` }), []);
      });
    });

    test(`the list of a narrow window says it, and it opens, ${look}`, () =>
      inWindow({ ...LIMIT, language, theme, size: NARROW }, async (view, page) => {
        await page.locator(".cv-row").first().waitFor();
        await settled(view);
        const rows = page.locator('.cv-row[data-look="limit"]');
        assert.equal(await rows.count(), 2);
        for (const row of await rows.all()) {
          assert.ok((await textOf(row)).includes(whole));
          assert.match(await row.ariaSnapshot(), new RegExp(`button ".*${whole}.*"`));
        }
        await rows.first().click();
        await rows.first().evaluate((row) => row.scrollIntoView({ block: "center" }));
        await settled(view);
        assert.deepEqual(await measure(page, { within: 'li:has(> [data-look="limit"])' }), []);
        assert.deepEqual(view.problems, []);
      }));
  }

  test("the places of the plan stay, and the step loses it when its conversation goes on", () =>
    withPlan({}, null, async (view, page) => {
      const boxes = () =>
        page.locator("[data-step], .cv-plan, .cv-end").evaluateAll((all) =>
          all.map((one) => {
            const { x, y, width } = one.getBoundingClientRect();
            return [one.dataset.step ?? one.className, x, y, width].join(" ");
          }),
        );
      const before = await boxes();
      const calls = await page.evaluate(() => window.harness.sample.state.calls);
      await view.put(nowAt(calls, [CLAUDE, CODEX], null));
      await mark(block(page, STEPS.codex)).waitFor({ state: "detached" });
      await settled(view);
      for (const id of Object.values(STEPS)) {
        assert.equal(await mark(block(page, id)).count(), 0);
        assert.equal(await block(page, id).locator(".cv-beam").count(), 1);
        assert.ok(!(await textOf(block(page, id))).includes(WORDS.en.part));
      }
      assert.deepEqual(await boxes(), before);
    }));

  test("neither yellow nor red marks it", () =>
    withPlan({}, null, async (_view, page) => {
      for (const id of Object.values(STEPS)) {
        const used = await block(page, id).evaluate((own) => {
          const names = ["--yellow", "--yb", "--ybg", "--yt", "--red"];
          const known = names.filter((name) => getComputedStyle(own).getPropertyValue(name) !== "");
          const loud = known.map((name) => {
            const probe = document.createElement("i");
            probe.style.color = `var(${name})`;
            own.append(probe);
            const { color } = getComputedStyle(probe);
            probe.remove();
            return color;
          });
          return [own, ...own.querySelectorAll("*")].flatMap((one) => {
            const { color, backgroundColor, borderTopColor, stroke } = getComputedStyle(one);
            return [color, backgroundColor, borderTopColor, stroke].filter((c) => loud.includes(c));
          });
        });
        assert.deepEqual(used, [], id);
      }
    }));
});
