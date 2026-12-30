// A plan of five features or more on the canvas (docs/canvas-timeline.md section 12): the scene of the
// reference at both levels, its filter, its small map, and the plan whose conversation ended.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { demo } from "../story/engine.ts";
import { measure, measureControls } from "../measure.ts";
import { place, settled, windows } from "../canvas/window.mjs";

const inWindow = windows();
/** The two plans of the story. Its lists are those of another realm, which are equal to none here. */
const [SHOP, NOTES] = [demo.sc.SHOP, demo.sc.NOTES].map(({ T }) => ({ T: [...T] }));
const LOOKS = { done: "done", todo: "todo", run: "doing", wait: "waiting", stop: "stopped" };
/** The states as the kit says them. */
const SAID = {
  ko: { done: "완료", todo: "할 일", doing: "진행 중", waiting: "답 대기", stopped: "중지됨" },
  en: { done: "Done", todo: "To do", doing: "In progress", waiting: "Waiting", stopped: "Stopped" },
};
const FILTERS = {
  ko: ["전부", "진행 중인 항목", "내 답이 필요한 것"],
  en: ["All", "Active", "Needs your answer"],
};

const open = (use, options = {}) =>
  inWindow({ scene: "lite-big", ...options }, async (view, page) => {
    await page.locator(".cv-b-block").first().waitFor();
    await settled(view);
    await use(view, page);
    assert.deepEqual(view.problems, []);
  });
const notes = { settings: { project: "w-notes-api" } };

const level = (page) => page.locator(".cv-levels b").innerText();
const farther = (page, name = "Smaller") => page.getByRole("button", { name, exact: true }).click();
const said = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
/** Every block: its ID, the state its class has, its words, and its label. */
const blocks = (page) =>
  page.locator(".cv-b-block").evaluateAll((all) =>
    all.map((one) => {
      const looks = ["todo", "doing", "waiting", "stopped", "done", "dropped"];
      const { x, y, width, height } = one.getBoundingClientRect();
      return {
        ...{ id: one.dataset.feature, text: one.innerText.replace(/\s+/g, " ").trim() },
        look: looks.find((look) => one.classList.contains(`cv-b-${look}`)),
        ...{ label: one.getAttribute("aria-label"), tip: one.dataset.tip ?? null },
        ...{ isPale: getComputedStyle(one).opacity !== "1", tabIndex: one.tabIndex },
        ...{ x, y, width, height },
      };
    }),
  );

/** Blocks that touch each other, and lines that run through a block they do not lead to. */
const faults = (page) =>
  page.evaluate(() => {
    const all = [...document.querySelectorAll(".cv-b-block")].map((one) => ({
      id: one.dataset.feature,
      box: one.getBoundingClientRect(),
    }));
    const touching = all.flatMap(({ id, box: a }, i) =>
      all
        .slice(i + 1)
        .filter(
          ({ box: b }) =>
            a.right + 8 > b.left &&
            b.right + 8 > a.left &&
            a.bottom + 8 > b.top &&
            b.bottom + 8 > a.top,
        )
        .map((other) => `${id} touches ${other.id}`),
    );
    const through = [...document.querySelectorAll(".cv-wire")].flatMap((line, i) => {
      const toPage = line.getScreenCTM();
      const long = line.getTotalLength();
      const hit = new Set();
      // Its two ends stand on the edges of the blocks it joins.
      for (let at = 1; at < long - 1; at += 2) {
        const { x, y } = line.getPointAtLength(at).matrixTransform(toPage);
        for (const { id, box } of all)
          if (x > box.left && x < box.right && y > box.top + 0.5 && y < box.bottom - 0.5)
            hit.add(id);
      }
      return [...hit].map((id) => `line ${i} runs through ${id}`);
    });
    return [...touching, ...through];
  });

/**
 * Words that end with dots. The names of the story are short, and so is every second line. A part of a
 * pixel that is missing is enough for the dots, and `scrollWidth` does not tell of it.
 */
const cut = (page) =>
  page.locator(".cv-b-block [data-tip-cut], .cv-b-bar b").evaluateAll((all) =>
    all.flatMap((one) => {
      const words = document.createRange();
      words.selectNodeContents(one);
      const [needs, has] = [words, one].map((part) => part.getBoundingClientRect().width);
      return needs > has ? [`${one.innerText}: ${needs} in ${has}`] : [];
    }),
  );

/** The blocks the percentage lies over. */
const underPercent = (page) =>
  page.evaluate(() => {
    const over = document.querySelector(".cv-percent").getBoundingClientRect();
    return [...document.querySelectorAll(".cv-b-block")]
      .filter((one) => {
        const box = one.getBoundingClientRect();
        return (
          box.left < over.right &&
          box.right > over.left &&
          box.top < over.bottom &&
          box.bottom > over.top
        );
      })
      .map((one) => one.dataset.feature);
  });

for (const [language, theme] of [
  ["ko", "light"],
  ["en", "dark"],
  ["en", "light"],
  ["ko", "dark"],
])
  describe(`${language}, ${theme}`, { concurrency: 3 }, () => {
    const smaller = { ko: "작게", en: "Smaller" }[language];

    test("the scene of the reference at 70 %", () =>
      open(
        async (_view, page) => {
          const all = await blocks(page);
          assert.deepEqual(
            all.map(({ look }) => look),
            SHOP.T.map(({ st }) => LOOKS[st]),
          );
          const lines = {
            ko: { 로그인: "85%, 9분", "배송 조회": "60%, 20분", 환불: "답 대기 3분 1" },
            en: { 로그인: "85%, 9 min", "배송 조회": "60%, 20 min", 환불: "Waiting 3 min 1" },
          }[language];
          assert.deepEqual(
            all.map(({ text }) => text),
            SHOP.T.map(({ t }) => (t in lines ? `${t} ${lines[t]}` : t)),
          );
          assert.deepEqual(
            all.map(({ height }) => height),
            SHOP.T.map(({ st }) => (st === "done" || st === "todo" ? 46 : 72)),
          );
          // Each says its state, and the one that waits its number, in words.
          const marks = await page
            .locator(".cv-b-block")
            .evaluateAll((every) =>
              every.map((one) =>
                [...one.querySelectorAll(".kit-sti, .cv-b-pin")].map((mark) =>
                  mark.getAttribute("aria-label"),
                ),
              ),
            );
          const number = { ko: "1번 요청", en: "Request 1" }[language];
          assert.deepEqual(
            marks,
            SHOP.T.map(({ st }) => [SAID[language][LOOKS[st]], ...(st === "wait" ? [number] : [])]),
          );
          const percent = {
            ko: "45% 추정 기능 20개 중 7개 완료",
            en: "45% Estimate 7 of 20 features done",
          }[language];
          assert.equal((await said(page.locator(".cv-percent"))).replace(" %", "%"), percent);
          assert.deepEqual(await page.locator(".cv-b-filter button").allInnerTexts(), [
            ...FILTERS[language],
            { ko: "메시지\nCtrl L", en: "Message\nCtrl L" }[language],
          ]);
          assert.deepEqual(await faults(page), []);
          assert.deepEqual(await cut(page), []);
          assert.deepEqual(await measure(page, { within: ".cv-board" }), []);
          assert.deepEqual(await measureControls(page, { within: ".cv-board" }), []);
        },
        { language, theme },
      ));

    test("the same at 35 %", () =>
      open(
        async (view, page) => {
          await farther(page, smaller);
          await settled(view);
          assert.equal(await level(page), "35%");
          const all = await blocks(page);
          const isLive = ({ st }) => st !== "done" && st !== "todo";
          // Only those that go on, wait or stand still have their name, every one says it.
          assert.deepEqual(
            all.map(({ text }) => text),
            SHOP.T.map((step) => (isLive(step) ? step.t : "")),
          );
          const number = { ko: ", 1번 요청", en: ", Request 1" }[language];
          assert.deepEqual(
            all.map(({ label }) => label),
            SHOP.T.map(
              ({ t, st }) => `${t}, ${SAID[language][LOOKS[st]]}${st === "wait" ? number : ""}`,
            ),
          );
          assert.deepEqual(
            all.map(({ tip }) => tip),
            SHOP.T.map(({ t }) => t),
          );
          assert.ok(all.every(({ width, height }) => width === 96 && height === 26));
          assert.deepEqual(await faults(page), []);
          assert.deepEqual(await cut(page), []);
          assert.deepEqual(await underPercent(page), []);
          assert.deepEqual(await measure(page, { within: ".cv-board" }), []);
        },
        { language, theme },
      ));

    test("the plan whose conversation ended has no filter and no small map", () =>
      open(
        async (_view, page) => {
          const all = await blocks(page);
          assert.deepEqual(
            all.map(({ look }) => look),
            NOTES.T.map(({ st }) => LOOKS[st]),
          );
          const pill = {
            ko: "종료된 대화의 맵 여기서 이어 가기 메시지 Ctrl L",
            en: "Map of a chat that has ended Go on here Message Ctrl L",
          }[language];
          assert.equal(await said(page.locator(".cv-follow")), pill);
          assert.equal(await page.locator(".cv-b-filter, .cv-b-map").count(), 0);
          assert.deepEqual(await faults(page), []);
          assert.deepEqual(await cut(page), []);
          assert.deepEqual(await measure(page, { within: ".cv-board" }), []);
        },
        { language, theme, ...notes },
      ));
  });

describe("the filter", { concurrency: 3 }, () => {
  test("leaves out what it says, and what is left out stays where it is", () =>
    open(async (_view, page) => {
      const before = await blocks(page);
      const keeps = {
        All: () => true,
        Active: (look) => ["doing", "waiting", "stopped"].includes(look),
        "Needs your answer": (look) => look === "waiting",
      };
      for (const shown of ["70%", "35%"]) {
        assert.equal(await level(page), shown);
        for (const [name, keep] of Object.entries(keeps)) {
          const button = page.getByRole("button", { name, exact: true });
          await button.click();
          assert.equal(await button.getAttribute("aria-pressed"), "true");
          assert.equal(await page.locator('.cv-b-filter [aria-pressed="true"]').count(), 1);
          const all = await blocks(page);
          assert.deepEqual(
            all.map(({ isPale }) => isPale),
            all.map(({ look }) => !keep(look)),
          );
          assert.equal(all.length, before.length);
        }
        if (shown === "70%") await farther(page);
      }
    }));

  test("leaves nothing out where it is not offered", () =>
    open(async (_view, page) => {
      await page.evaluate(async () =>
        (await window.harness.app.canvas()).useCanvas.getState().set({ filter: "mine" }),
      );
      assert.equal((await blocks(page)).filter(({ isPale }) => isPale).length, 0);
    }, notes));

  test("and the levels are what Tab reaches, and no block or map is", () =>
    open(async (_view, page) => {
      await page.locator(".cv-board").focus();
      const reached = [];
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press("Tab");
        const name = await page.evaluate(() => {
          const at = document.activeElement;
          if (!at?.closest(".cv-board")) return null;
          return at.getAttribute("aria-label") ?? at.innerText.trim();
        });
        if (name === null) break;
        reached.push(name);
      }
      // There is no larger level than the one that is shown.
      assert.deepEqual(reached, [
        ...["Smaller", "Fit", "All", "Active", "Needs your answer", "Message"],
      ]);
      assert.ok((await blocks(page)).every(({ tabIndex }) => tabIndex === -1));
    }));
});

describe("the small map", { concurrency: 3 }, () => {
  const map = (page) => page.getByRole("img", { name: "Whole map" });
  const seen = (page) => page.locator(".cv-b-seen").count();
  const middleOf = ({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 });
  /** Where the middle of a feature lies on the map. */
  const onMap = (page, index) =>
    page
      .locator(".cv-b-map rect:not(.cv-b-seen)")
      .nth(index)
      .boundingBox()
      .then((box) => middleOf(box));

  test("has a bar for each feature in the lower right corner", () =>
    open(async (_view, page) => {
      assert.deepEqual(await map(page).boundingBox(), { x: 1118, y: 720, width: 306, height: 162 });
      assert.equal(await page.locator(".cv-b-map rect").count(), SHOP.T.length);
      // All of the plan is in view.
      assert.equal(await seen(page), 0);
    }));

  test("takes a press also between its bars, and leads to the nearest place", () =>
    open(async (_view, page) => {
      const { x, y } = await map(page).boundingBox();
      await page.mouse.click(x + 5, y + 20);
      assert.equal(await seen(page), 1);
      // It is left of every block: the edge of the first one stands in the middle of the room.
      assert.equal((await blocks(page))[0].x, (1440 - 338) / 2);
    }));

  test("a press leads to that place at 70 %, and a drag goes on from there", () =>
    open(async (_view, page) => {
      await farther(page);
      assert.equal(await level(page), "35%");
      const [first, second] = [
        SHOP.T.findIndex(({ st }) => st === "wait"),
        SHOP.T.findIndex(({ st }) => st === "run"),
      ];
      const isInMiddle = async (index) => {
        const { x, y } = middleOf((await blocks(page))[index]);
        // The middle of the room beside the panel and below the title bar. A pixel of the map is four.
        assert.ok(Math.abs(x - (1440 - 338) / 2) <= 5, `${x}`);
        assert.ok(Math.abs(y - (44 + (900 - 44) / 2)) <= 5, `${y}`);
      };
      const from = await onMap(page, first);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      assert.equal(await level(page), "70%");
      await isInMiddle(first);
      assert.equal(await seen(page), 1);
      const to = await onMap(page, second);
      await page.mouse.move(to.x, to.y, { steps: 3 });
      await isInMiddle(second);
      await page.mouse.up();
      const rests = await place(page);
      await page.mouse.move(from.x, from.y);
      assert.deepEqual(await place(page), rests);
      // Fitting has all of it in view again.
      await page.getByRole("button", { name: "Fit" }).click();
      assert.equal(await seen(page), 0);
    }));

  test("shows the part in view of a plan that does not fit, and is there from 1180 on", () =>
    open(
      async (view, page) => {
        assert.equal(await seen(page), 1);
        await page.setViewportSize({ width: 1179, height: 800 });
        await settled(view);
        assert.equal(await map(page).count(), 0);
      },
      { size: { width: 1180, height: 800 } },
    ));
});

describe("the percentage", { concurrency: 3 }, () => {
  for (const [width, left] of [
    [1440, 776],
    [1180, 582],
    [900, 36],
  ])
    test(`lies over no block in a window ${width} wide`, () =>
      open(
        async (view, page) => {
          assert.equal((await page.locator(".cv-percent").boundingBox()).x, left);
          assert.deepEqual(await underPercent(page), []);
          const found = await measure(page, { within: ".cv-board" });
          // A plan that is larger than the window is moved to be read.
          assert.deepEqual(
            found.filter(({ kind }) => !["offscreen", "covered", "cut"].includes(kind)),
            [],
          );
          await farther(page);
          await settled(view);
          assert.deepEqual(await underPercent(page), []);
          // Moved below it, the plan leaves the percentage a ground of its own.
          assert.equal(await page.locator(".cv-over").count(), 0);
          await page.mouse.move(60, 600);
          await page.mouse.wheel(0, 90);
          assert.equal(await page.locator(".cv-over").count(), 1);
        },
        { size: { width, height: 900 } },
      ));
});

describe("a host that is away", { concurrency: 3 }, () => {
  test("leaves the plan grey, and nothing can be sent", () =>
    open(async (view, page) => {
      await view.send({ type: "host", host: { state: "away" } });
      await page.locator(".cv-board[data-away]").waitFor();
      const filterOf = (part) => page.locator(part).evaluate((one) => getComputedStyle(one).filter);
      assert.equal(await filterOf(".cv-moves"), "grayscale(1)");
      assert.equal(await filterOf(".cv-b-map"), "grayscale(1)");
      assert.match(await said(page.locator(".cv-percent")), /As of 14:31$/);
      assert.equal(await page.locator(".cv-b-beam").count(), 0);
      const { length } = await view.log();
      // The filter and the levels are only of this window.
      await page.getByRole("button", { name: "Active", exact: true }).click();
      await page.locator(".cv-b-waiting").click();
      await page.locator(".cv-b-map").click();
      assert.equal((await view.log()).length, length);
      // The card can be read, unfolded and copied from. Its answers cannot be given.
      assert.equal(await page.locator(".cd-card .ui-button").count(), 3);
      assert.equal(await page.locator(".cd-card .ui-button:enabled").count(), 0);
    }));

  test("says of a conversation that ended what it said before", () =>
    open(async (view, page) => {
      await view.send({ type: "host", host: { state: "away" } });
      await page.locator(".cv-board[data-away]").waitFor();
      const pill = page.locator(".cv-follow");
      assert.equal(await said(pill), "Map of a chat that has ended Go on here Message Ctrl L");
      assert.ok(await pill.getByRole("button", { name: "Go on here" }).isDisabled());
    }, notes));
});

test("nothing moves for somebody who asked for that", () =>
  open(async (_view, page) => {
    const moving = await page.evaluate(
      () => document.getAnimations().filter(({ playState }) => playState === "running").length,
    );
    assert.equal(moving, 0);
  }));
