// A step that an undo set back, on the canvas (docs/inside.md section 6, docs/canvas-timeline.md section
// 12): its block at each level, the percentage and the list of a narrow window. Two steps that were done
// are set back by one undo, and nothing else is.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { choose, step } from "../levels/window.mjs";
import { measure, measureControls } from "../measure.ts";
import { setBack } from "../story/undone.ts";
import { block, holdCursors, settled, TALL, windows } from "./window.mjs";

const inWindow = windows();
const SCENE = "lite-now";
/** One alone below another, and one that shares its row. */
const BACK = { alone: "s2", beside: "b2" };
const { options: UNDONE } = setBack(SCENE, { steps: Object.values(BACK), since: 3 });
const NARROW = { width: 360, height: 900 };

const SAID = {
  en: {
    state: "Undone, to do again",
    whole: "Undone 14:31, to do again",
    fell: "Was 54%, 2 steps undone",
  },
  ko: {
    state: "되돌림, 다시 할 일",
    whole: "14:31에 되돌림, 다시 할 일",
    fell: "54%에서 단계 2개 되돌림",
  },
};
const LOOKS = [
  ["en", "light"],
  ["en", "dark"],
  ["ko", "light"],
  ["ko", "dark"],
];
const textOf = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
/** What a screen reader is told: the name of the control, or what stands in it. */
const heard = (locator) => locator.ariaSnapshot();

const isReadable = async (page, within = ".cv") => {
  await holdCursors(page);
  assert.deepEqual(await measure(page, { within, quiet: ".cv-dropped *" }), []);
  assert.deepEqual(await measureControls(page, { within }), []);
};
const boxesOf = (page) =>
  page.locator("[data-step], .cv-plan, .cv-end").evaluateAll((all) =>
    all.map((one) => {
      const { x, y, width, height } = one.getBoundingClientRect();
      return [one.dataset.step ?? one.className, x, y, width, height].join(" ");
    }),
  );
/** What a person sees of a mark without its colour. */
const shapeOf = (mark) =>
  mark.evaluate((one) => [...one.querySelectorAll("*")].map(({ tagName }) => tagName).join());

describe("a step that an undo set back", { concurrency: 5 }, () => {
  for (const [language, theme] of LOOKS) {
    const { state, whole, fell } = SAID[language];
    const look = `${language}, ${theme}`;

    test(`the blocks say that it was undone, and the percentage says why it fell, ${look}`, () =>
      inWindow({ ...UNDONE, language, theme, size: TALL }, async (view, page) => {
        await page.locator(".cv-end").waitFor();
        await settled(view);
        assert.equal(await textOf(block(page, BACK.alone).locator(".cv-line")), whole);
        // Beside another one it has room for a part, and the pointer has all of it.
        const part = block(page, BACK.beside).locator(".cv-line > span");
        assert.ok(["Undone 14:31", state].includes(await textOf(part)));
        assert.equal(await part.getAttribute("data-tip"), whole);
        for (const id of Object.values(BACK)) {
          const own = block(page, id);
          await own.getByRole("img", { name: state, exact: true }).waitFor();
          assert.match(await heard(own), new RegExp(`button ".*${state}.*"`));
          assert.notEqual(
            await shapeOf(own.locator(".kit-sti")),
            await shapeOf(block(page, "b4").locator(".kit-sti")),
          );
        }
        assert.ok((await textOf(page.locator(".cv-percent"))).endsWith(fell));
        await isReadable(page);
        assert.deepEqual(view.problems, []);
      }));

    test(`60 % has its mark, and says it at the pointer and to a reader, ${look}`, () =>
      inWindow({ ...UNDONE, language, theme, size: TALL }, async (view, page) => {
        await page.locator(".cv-end").waitFor();
        await choose(page, { zoom: 60, place: null });
        await page.locator(".cv-l-world").waitFor();
        await settled(view);
        for (const id of Object.values(BACK)) {
          const own = step(page, id);
          assert.ok((await own.getAttribute("data-tip")).endsWith(`, ${whole}`));
          assert.ok((await heard(own)).includes(whole));
          assert.equal(await own.locator(".kit-sti").getAttribute("aria-label"), state);
        }
        await isReadable(page);
        assert.deepEqual(view.problems, []);
      }));

    test(`200 % says it beside the name, and shows none of the code that was taken back, ${look}`, () =>
      inWindow({ ...UNDONE, language, theme, size: TALL }, async (view, page) => {
        await page.locator(".cv-end").waitFor();
        await choose(page, { zoom: 200, focus: BACK.alone, place: null });
        await page.locator(".cv-l-world").waitFor();
        await settled(view);
        const own = step(page, BACK.alone);
        assert.equal(await textOf(own.locator(".cv-l-when")), whole);
        assert.equal(await own.locator(".cv-l-code, .cv-l-results").count(), 0);
        const tasks = own.locator(".cv-l-tasks .kit-sti");
        assert.ok((await tasks.count()) > 0);
        assert.deepEqual(
          [...new Set(await tasks.evaluateAll((all) => all.map((one) => one.dataset.state)))],
          ["todo"],
        );
        assert.deepEqual(await measure(page, { within: `[data-step="${BACK.alone}"]` }), []);
        assert.deepEqual(view.problems, []);
      }));

    test(`a narrow window has it as a row of its own, and it opens, ${look}`, () =>
      inWindow({ ...UNDONE, language, theme, size: NARROW }, async (view, page) => {
        await page.locator(".cv-row").first().waitFor();
        await settled(view);
        const rows = page.locator('.cv-row[data-look="undone"]');
        assert.equal(await rows.count(), 2);
        assert.ok((await textOf(rows.first())).endsWith(whole));
        assert.match(await heard(rows.first()), new RegExp(`button ".*${state}.*"`));
        assert.ok((await textOf(page.locator(".cv-far"))).endsWith(fell));
        await rows.first().click();
        assert.equal(await page.locator(".cv-detail .kit-sti[data-state='todo']").count(), 3);
        // The pill of the conversation and that of the requests lie over the end of the list.
        await rows.first().evaluate((row) => row.scrollIntoView({ block: "center" }));
        assert.deepEqual(await measure(page, { within: 'li:has(> [data-look="undone"])' }), []);
        assert.deepEqual(await measure(page, { within: ".cv-far" }), []);
        assert.deepEqual(view.problems, []);
      }));
  }

  // The plan stands clear of the percentage, so a sentence that is too wide would push it aside.
  for (const language of ["en", "ko"])
    test(`nothing on the canvas moves because of it, ${language}`, async () => {
      const places = [];
      const size = { width: 1280, height: 900 };
      for (const options of [{ scene: SCENE }, UNDONE])
        await inWindow({ ...options, language, size }, async (view, page) => {
          await page.locator(".cv-end").waitFor();
          await settled(view);
          const all = [await boxesOf(page)];
          await choose(page, { zoom: 60, place: null });
          await page.locator(".cv-l-world").waitFor();
          await settled(view);
          places.push([...all, await boxesOf(page)]);
        });
      assert.deepEqual(places[1], places[0]);
    });

  test("neither yellow nor red marks it", () =>
    inWindow({ ...UNDONE, size: TALL }, async (view, page) => {
      await page.locator(".cv-end").waitFor();
      await settled(view);
      await block(page, BACK.alone).locator('[data-state="undone"]').waitFor();
      const looks = await block(page, BACK.alone).evaluate((own) => {
        const colours = ["--yellow", "--yb", "--ybg", "--yt", "--red"].map((name) => {
          const probe = document.createElement("i");
          probe.style.color = `var(${name})`;
          own.append(probe);
          const { color } = getComputedStyle(probe);
          probe.remove();
          return color;
        });
        const used = [own, ...own.querySelectorAll("*")].flatMap((one) => {
          const { color, backgroundColor, borderTopColor, stroke } = getComputedStyle(one);
          return [color, backgroundColor, borderTopColor, stroke];
        });
        return used.filter((colour) => colours.includes(colour));
      });
      assert.deepEqual(looks, []);
    }));

  test("a host that keeps who worked on it does not make it look worked on", () =>
    inWindow(
      { ...setBack(SCENE, { steps: [BACK.alone], keeps: true }).options, size: TALL },
      async (view, page) => {
        await page.locator(".cv-end").waitFor();
        await settled(view);
        const own = block(page, BACK.alone);
        assert.equal(await own.locator(".kit-ag").count(), 0);
        assert.equal(await textOf(own.locator(".cv-line")), SAID.en.whole);
        assert.ok((await textOf(page.locator(".cv-percent"))).endsWith("1 step undone"));
      },
    ));
});
