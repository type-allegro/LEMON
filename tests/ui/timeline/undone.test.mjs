// A step that an undo set back, on the timeline (docs/inside.md section 6, docs/canvas-timeline.md
// section 13): its place on the track, the tabs `Step` and `Plan`, the page of the step, the large
// timeline with the percentage, the narrow window, and an earlier moment.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { settled, withBench } from "../bench/open.ts";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { piece, SIZES, withTime } from "../narrowtime/open.ts";
import { setBack } from "../story/undone.ts";
import { choose, withWide } from "../wide/open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const SCENE = "pro-now";
/** One whose place has room for the whole sentence, and one that has room for a part of it. */
const BACK = { long: "s2", short: "b2" };
const WIDE = { width: 1280, height: 900 };
const { options: UNDONE, at: WHEN } = setBack(SCENE, { steps: Object.values(BACK), since: 3 });

const SAID = {
  en: {
    state: "Undone, to do again",
    whole: "Undone 14:31, to do again",
    part: "Undone 14:31",
    fell: "Was 54%, 2 steps undone",
    open: "Open as a timeline",
  },
  ko: {
    state: "되돌림, 다시 할 일",
    whole: "14:31에 되돌림, 다시 할 일",
    part: "14:31에 되돌림",
    fell: "54%에서 단계 2개 되돌림",
    open: "타임라인으로 펼치기",
  },
};
const LOOKS = [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
];
const textOf = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
/** Where the step is expected to be done again, and where it was done. */
const ahead = (page, id) => page.locator(`.tl-clip[data-step="${id}"][data-look="ahead"]`);
const work = (page, id) => page.locator(`.tl-clip[data-step="${id}"][data-look="work"]`);

describe("a step that an undo set back", { concurrency: 5 }, () => {
  for (const [language, theme] of LOOKS) {
    const { state, whole, part, fell, open } = SAID[language];
    const look = `${language}, ${theme}`;
    const options = { ...UNDONE, language, theme, size: WIDE };

    test(`its place on the track and the tab of the step say so, ${look}`, () =>
      withBench(harness, options, async (view, page) => {
        await choose(page, { step: BACK.short, right: "step" });
        await page.locator(".tl-back").waitFor();
        await settled(view);
        assert.equal(await textOf(ahead(page, BACK.long).locator(".tl-clipnote")), whole);
        assert.equal(await textOf(ahead(page, BACK.short).locator(".tl-clipnote")), part);
        for (const id of Object.values(BACK)) {
          const own = ahead(page, id);
          assert.equal(await own.locator('.kit-sti[data-state="undone"]').count(), 1);
          assert.ok((await own.getAttribute("aria-label")).includes(`, ${whole}, `));
          // What was done is still told as it was.
          assert.ok(!(await work(page, id).first().getAttribute("aria-label")).includes(whole));
        }
        // One that nobody began has neither.
        assert.equal(await ahead(page, "b4").locator(".kit-sti, .tl-clipnote").count(), 0);
        assert.equal(await textOf(page.locator(".tl-back")), whole);
        for (const within of [".tl-board", ".tl-right"])
          assert.deepEqual(await measure(page, { within, quiet: ":disabled" }), [], within);
      }));

    test(`the plan has its mark and the time, ${look}`, () =>
      withBench(harness, options, async (view, page) => {
        await choose(page, { right: "plan" });
        await page.locator(".tl-pl").first().waitFor();
        await settled(view);
        const rows = page.locator('.tl-pl:has([data-state="undone"])');
        assert.equal(await rows.count(), 2);
        assert.equal(await textOf(rows.first().locator("em")), part);
        assert.match(await rows.first().ariaSnapshot(), new RegExp(`button "${state} .+ ${part}"`));
        assert.deepEqual(await measure(page, { within: ".tl-right" }), []);
      }));

    test(`its page has what was done, and says that it was undone, ${look}`, async () => {
      for (const size of [WIDE, SIZES.least])
        await withBench(harness, { ...options, size }, async (view, page) => {
          await choose(page, { step: BACK.short, page: "step" });
          await page.locator(".tl-step-clip").first().waitFor();
          await settled(view);
          const line = page.locator(".tl-step-name > p").last();
          assert.equal(await textOf(line), whole);
          assert.equal(await line.locator(".kit-sti").getAttribute("aria-label"), state);
          assert.equal(await page.locator(".tl-step-clip-open").count(), 0);
          assert.deepEqual(await measure(page, { within: ".tl-step-head" }), []);
        });
    });

    test(`the large timeline says it, and why the percentage fell, ${look}`, () =>
      withWide(harness, options, async (view, page) => {
        assert.equal(await textOf(ahead(page, BACK.long).locator(".tl-clipnote")), whole);
        const percent = page.locator(".tl-wide-percent");
        assert.ok((await textOf(percent.locator(".ui-unseen"))).endsWith(fell));
        assert.ok((await textOf(percent.locator("div > p"))).endsWith(fell));
        assert.deepEqual(await measure(page, { within: ".tl-wide-percent" }), []);
        assert.deepEqual(await measure(page, { within: ".tl-wide-board" }), []);
      }));

    test(`a narrow window has its mark, and its page behind it, ${look}`, () =>
      withTime(harness, { ...options, size: SIZES.least }, async (page) => {
        const own = page.locator(piece(BACK.short, "ahead"));
        assert.ok((await own.getAttribute("aria-label")).includes(`, ${whole}, `));
        assert.equal(await own.locator('.kit-sti[data-state="undone"]').count(), 1);
        assert.equal(await page.locator(piece("b4", "ahead")).locator(".kit-sti").count(), 0);
        await own.evaluate((one) => one.scrollIntoView({ block: "center" }));
        assert.deepEqual(await measure(page, { within: ".tl-n" }), []);
        assert.deepEqual(await measureControls(page, { within: ".tl-n" }), []);
        await own.click();
        await page.locator(".tl-step-name").waitFor();
        assert.equal(await textOf(page.locator(".tl-step-name > p").last()), whole);
      }));

    test(`the button to its time is there for what was done alone, ${look}`, () => {
      // The host cleared when the one that was set back began. `undone` is null for one that nobody
      // began, and a host that knows of no undo leaves it out.
      const [NEVER, OLDER] = ["b4", "b5"];
      const change = (sample) => {
        UNDONE.change(sample);
        const plan = Object.values(sample.plans).find((one) =>
          one?.steps.some((step) => step.undone),
        );
        const step = (id) => plan.steps.find((one) => one.id === id);
        step(NEVER).undone = null;
        delete step(OLDER).undone;
        assert.equal(step(BACK.short).started, null);
      };
      return withBench(harness, { ...options, change }, async (view, page) => {
        for (const [id, isOff] of [
          [NEVER, true],
          [BACK.short, false],
          [OLDER, true],
        ]) {
          await choose(page, { step: id, right: "step" });
          await page.locator(".tl-back").waitFor({ state: isOff ? "detached" : "attached" });
          const button = page.locator(".tl-right").getByRole("button", { name: open, exact: true });
          assert.equal(await button.isDisabled(), isOff, id);
        }
      });
    });
  }

  test("at an earlier moment it is as it was then", () =>
    withBench(harness, { ...UNDONE, size: WIDE }, async (view, page) => {
      const said = async (at) => {
        await choose(page, { step: BACK.short, page: "step", at });
        await settled(view);
        return textOf(page.locator(".tl-step-name > p").last());
      };
      assert.equal(await said(WHEN - 1000), "Claude 14:24 to 14:29, 5 min");
      assert.equal(await said(WHEN + 1000), SAID.en.whole);
      assert.equal(await said(null), SAID.en.whole);
    }));
});
