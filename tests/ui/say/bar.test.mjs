// The message bar of the canvas (docs/inside.md section 3): its button in the pill, how it opens and
// closes, whom it speaks to, and where it stands.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { settled } from "../canvas/window.mjs";
import { alone, called, LONG, LONG_KO, said, STATES } from "./states.mjs";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const DONE = { result: {} };
const ANSWERS = { "session.send": DONE, "session.continue": DONE, "session.resume": DONE };
const WIDE = { width: 1280, height: 800 };
const SMALL = { width: 360, height: 720 };
const PAUSE = 750;

async function withBar(options, run) {
  const view = await harness.open({
    ...{ scene: "lite-now", size: WIDE, answers: ANSWERS },
    ...options,
  });
  try {
    await settled(view);
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}
const pill = (page) => page.locator(".cv-follow");
const message = (page) => page.locator(".cv-message");
const bar = (page) => page.locator(".cv-say:not(.cv-say-leaves)");
const field = (page) => bar(page).getByRole("textbox");
const gone = (page) => page.locator(".cv-say").waitFor({ state: "detached" });
const open = async (page) => {
  await page.keyboard.press("Control+l");
  await bar(page).waitFor();
};
/** What has the focus: the class of the element, or its text. */
const focus = (page) =>
  page.evaluate(() => document.activeElement.className || document.activeElement.innerText);
/**
 * Everything of the bar and of the pill that a person sees beginning or ending outside the window. Lines
 * of a long message that its box cuts off are not seen: where they would lie depends on how the system
 * sets the text.
 */
const outside = (page) =>
  page.locator(".cv-say, .cv-say *, .cv-pill, .cv-pill *").evaluateAll((all) => {
    /** What the ancestors that cut leave of an element. */
    const seen = (one) => {
      let { left, top, right, bottom } = one.getBoundingClientRect();
      for (let up = one.parentElement; up; up = up.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(up);
        const box = up.getBoundingClientRect();
        if (overflowX !== "visible")
          [left, right] = [Math.max(left, box.left), Math.min(right, box.right)];
        if (overflowY !== "visible")
          [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
      }
      return { left, top, right, bottom };
    };
    return all
      .map((one) => ({ is: one.outerHTML.slice(0, 80), ...seen(one) }))
      .filter(({ left, right, top, bottom }) => {
        const isSeen = left < right && top < bottom;
        return isSeen && (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight);
      })
      .map(({ is }) => is);
  });

describe("the bar opens in the place of the pill and closes", { concurrency: 4 }, () => {
  test("with its button and with Ctrl L, and the focus goes into the field and back", () =>
    withBar({}, async (_view, page) => {
      assert.equal(await message(page).getAttribute("aria-keyshortcuts"), "Control+L");
      assert.equal(await message(page).locator("kbd").innerText(), "Ctrl L");
      const at = await pill(page).boundingBox();
      await message(page).click();
      await bar(page).waitFor();
      assert.equal(await pill(page).count(), 0);
      assert.ok(await field(page).evaluate((one) => one === document.activeElement));
      const box = await bar(page).boundingBox();
      assert.ok(box.width <= 560 && box.width <= WIDE.width - 32, `${box.width} wide`);
      assert.ok(Math.abs(box.y + box.height - (at.y + at.height)) <= 1, "at the lower edge");
      await page.keyboard.press("Escape");
      await gone(page);
      assert.equal(await focus(page), "cv-message");

      await page.locator(".cv-panel button").first().focus();
      const before = await focus(page);
      await open(page);
      await page.keyboard.press("Escape");
      await gone(page);
      assert.equal(await focus(page), before);
    }));

  test("with a press outside, and what was typed stays", () =>
    withBar({}, async (view, page) => {
      await open(page);
      await page.keyboard.type("Use fixtures");
      await page.mouse.click(60, 660);
      await gone(page);
      await open(page);
      assert.equal(await field(page).inputValue(), "Use fixtures");
      // A press that began inside, such as a text that is chosen, ends nothing.
      const box = await bar(page).boundingBox();
      await page.mouse.move(box.x + 60, box.y + 60);
      await page.mouse.down();
      await page.mouse.move(60, 660, { steps: 4 });
      await page.mouse.up();
      assert.equal(await bar(page).count(), 1);
      assert.equal((await view.calls("session.send")).length, 0);
    }));

  test("Tab goes through it in the order it is read", () =>
    withBar({ answers: { ...ANSWERS, ...said(LONG) } }, async (_view, page) => {
      await open(page);
      await page.keyboard.type("Use fixtures");
      const passed = [];
      await bar(page).evaluate((one) => one.focus());
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Tab");
        passed.push(
          await page.evaluate(() => {
            const { activeElement: at } = document;
            return at.closest(".cv-say") && (at.getAttribute("aria-label") ?? at.innerText);
          }),
        );
      }
      assert.deepEqual(passed, [
        "Chat: 월 예산 한도",
        "Show all",
        "Message to Claude Code",
        "Send\nCtrl Enter",
        "Pause",
        "Stop",
      ]);
    }));

  test("in 160 ms, and without motion where the person asked for less", () =>
    withBar({ motion: true }, async (_view, page) => {
      const durations = () =>
        page
          .locator(".cv-say")
          .evaluate((one) => one.getAnimations().map(({ effect }) => effect.getTiming().duration));
      await page.keyboard.press("Control+l");
      assert.deepEqual(await durations(), [160]);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.keyboard.press("Escape");
      await gone(page);
      await page.keyboard.press("Control+l");
      await bar(page).waitFor();
      const still = await durations();
      assert.ok(
        still.every((duration) => duration <= 1),
        `${still}`,
      );
    }));
});

describe("what it says and sends", { concurrency: 4 }, () => {
  test("a message goes to the conversation the canvas follows", () =>
    withBar({}, async (view, page) => {
      const { session } = await page.evaluate(() => window.harness.sample.state.calls[0]);
      await open(page);
      await page.keyboard.type("Use fixtures");
      await page.keyboard.press("Control+Enter");
      await page.waitForFunction(() => document.querySelector(".cv-say textarea").value === "");
      const [{ change, ...sent }] = await view.calls("session.send");
      assert.ok(change);
      assert.deepEqual(sent, { session, text: "Use fixtures" });
    }));

  test("the last words are cut after six lines, with the rest behind a press", () =>
    withBar({ answers: { ...ANSWERS, ...said(LONG) } }, async (_view, page) => {
      await open(page);
      const words = page.locator(".cv-said > p");
      const lines = () =>
        words.evaluate((one) => one.clientHeight / parseFloat(getComputedStyle(one).lineHeight));
      await page.getByRole("button", { name: "Show all" }).waitFor();
      assert.equal(Math.round(await lines()), 6);
      await page.getByRole("button", { name: "Show all" }).click();
      await page.getByRole("button", { name: "Show less" }).waitFor();
      assert.ok((await lines()) > 6);
      assert.ok((await words.innerText()).endsWith("until then."));
      assert.deepEqual(await outside(page), []);
    }));

  test("the menu names the conversations that live, and each keeps what was typed to it", () =>
    withBar({}, async (view, page) => {
      await open(page);
      await page.keyboard.type("For the first");
      await page.locator(".cv-say-which").click();
      const rows = page.locator(".ui-menu [role=menuitemcheckbox]");
      await rows.first().waitFor();
      assert.equal(await bar(page).count(), 1, "the bar is still there");
      const live = await page.evaluate(() => {
        const { calls } = window.harness.sample.state;
        const here = calls[0].project;
        return calls.filter((call) => call.project === here && call.state !== "ended").length;
      });
      assert.equal(await rows.count(), live);
      assert.equal(await rows.first().getAttribute("aria-checked"), "true");
      assert.match(await rows.first().innerText(), /월 예산 한도[^]*Waits for an answer|Waiting/u);
      await rows.nth(1).click();
      await page.waitForFunction(() => document.querySelector(".cv-say textarea").value === "");
      await field(page).fill("For the second");
      await page.locator(".cv-say-which").click();
      await rows.first().click();
      await page.waitForFunction(
        () => document.querySelector(".cv-say textarea").value === "For the first",
      );
      await page.keyboard.press("Escape");
      await gone(page);
      assert.equal((await view.calls("session.send")).length, 0);
    }));

  test("a refused message stays in the bar with its reason, also after it was closed", () =>
    withBar(
      { answers: { "session.send": { error: { message: "Not now." } } } },
      async (_view, page) => {
        await open(page);
        await page.keyboard.type("Use fixtures");
        await page.keyboard.press("Control+Enter");
        await bar(page).getByRole("alert").waitFor();
        await page.keyboard.press("Escape");
        await gone(page);
        await open(page);
        assert.equal(await bar(page).getByRole("alert").innerText(), "Not now.");
        assert.equal(await field(page).inputValue(), "Use fixtures");
      },
    ));

  test("an ended conversation goes on from the pill", () =>
    withBar({ change: alone("ended") }, async (view, page) => {
      const goOn = pill(page).getByRole("button", { name: "Go on here" });
      await goOn.click();
      await page.waitForTimeout(PAUSE);
      assert.ok(await goOn.isDisabled(), "until the conversation shows it");
      assert.equal((await view.calls("session.resume")).length, 1);
      assert.deepEqual(await view.acts("copy"), []);
    }));

  test("the pill has the reason where it does not go on", () =>
    withBar(
      {
        change: alone("ended"),
        answers: { "session.resume": { error: { message: "The folder is gone." } } },
      },
      async (_view, page) => {
        await pill(page).getByRole("button", { name: "Go on here" }).click();
        const reason = page.locator(".cv-pill-refused");
        await reason.waitFor();
        assert.equal(await reason.innerText(), "The folder is gone.");
        assert.deepEqual(await outside(page), []);
      },
    ));
});

describe("each state, in both languages and in light and dark", { concurrency: 4 }, () => {
  for (const [name, language, theme] of [
    ...Object.keys(STATES).map((name, i) => [
      name,
      i % 2 ? "ko" : "en",
      i % 4 < 2 ? "light" : "dark",
    ]),
    ...Object.keys(STATES).map((name, i) => [
      name,
      i % 2 ? "en" : "ko",
      i % 4 < 2 ? "dark" : "light",
    ]),
  ])
    test(`${name}, ${language}, ${theme}`, () =>
      withBar({ change: alone(name), language, theme }, async (_view, page) => {
        const quiet = ":disabled";
        assert.deepEqual(await measure(page, { within: ".cv-pill.cv-follow", quiet }), []);
        await open(page);
        const hasField = name !== "never" && name !== "unread";
        assert.equal(await field(page).count(), hasField ? 1 : 0);
        assert.deepEqual(await measure(page, { within: ".cv-say", quiet }), []);
        assert.deepEqual(await measureControls(page, { within: ".cv-say" }), []);
        assert.deepEqual(await outside(page), []);
      }));
});

describe("the pill ends before the panel in every width", { concurrency: 4 }, () => {
  const WIDTHS = [720, 760, 820, 900, 1000, 1100, 1180, 1280, 1440];
  /** What of the pill a person cannot see: below the panel, below the zoom, or beside the window. */
  const hidden = (page) =>
    page.evaluate(() => {
      const box = (one) => document.querySelector(one).getBoundingClientRect();
      const pill = box(".cv-follow, .cv-b-filter");
      const [panel, zoom] = [box(".cv-panel"), box(".cv-levels")];
      const isBesideZoom = pill.left >= zoom.right || pill.bottom <= zoom.top;
      const buttons = [...document.querySelectorAll(":is(.cv-follow, .cv-b-filter) button")];
      const isCovered = (one) => {
        const { left, top, width, height } = one.getBoundingClientRect();
        return !one.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      };
      return [
        ...(pill.right > panel.left ? ["the panel"] : []),
        ...(isBesideZoom ? [] : ["the zoom"]),
        ...buttons.filter(isCovered).map((one) => one.innerText),
      ];
    });
  for (const [name, options] of [
    ...["turn", "now", "paused", "ended"].map((name) => [name, { change: alone(name) }]),
    ["the filter", { scene: "lite-big" }],
  ])
    for (const language of ["en", "ko"])
      test(`${name}, ${language}`, () =>
        withBar({ ...options, language }, async (view, page) => {
          for (const width of WIDTHS) {
            await page.setViewportSize({ width, height: 800 });
            await settled(view);
            assert.deepEqual(await hidden(page), [], `${width}`);
            assert.equal(await message(page).count(), 1, `${width}`);
          }
          // All of it is there again.
          await page.locator(".cv-message > kbd").waitFor();
        }));
});

describe("the other canvases", { concurrency: 4 }, () => {
  for (const [language, words] of Object.entries({ en: LONG, ko: LONG_KO }))
    for (const name of ["turn", "takes", "ended", "paused", "never"])
      test(`nothing lies outside a window of 360: ${name}, ${language}`, () =>
        withBar(
          {
            ...{ scene: "lite-list", size: SMALL, language, change: alone(name) },
            answers: { ...ANSWERS, ...said(words) },
          },
          async (_view, page) => {
            await page.locator(".cv-grab").click();
            await message(page).waitFor();
            assert.deepEqual(await outside(page), []);
            await message(page).click();
            await bar(page).waitFor();
            await settled({ page, log: _view.log });
            assert.deepEqual(await outside(page), []);
            const { x, width } = await bar(page).boundingBox();
            assert.deepEqual([x, width], [16, 328]);
            const quiet = ":disabled";
            assert.deepEqual(await measure(page, { within: ".cv-say", quiet }), []);
          },
        ));

  test("before a plan, a conversation that ended goes on from its pill beside the ways to call", () =>
    withBar({ scene: "lite-before", change: called("ended") }, async (view, page) => {
      // Nothing of it is still there, so the screen says how a conversation calls.
      await page.getByRole("button", { name: "Copy /lemon app" }).waitFor();
      const goOn = pill(page).getByRole("button", { name: "Go on here" });
      await goOn.waitFor();
      assert.deepEqual(await outside(page), []);
      assert.deepEqual(await measure(page, { within: ".cv-board" }), []);
      await goOn.click();
      await page.waitForTimeout(PAUSE);
      assert.equal((await view.calls("session.resume")).length, 1);
      // Its bar opens there as on every canvas.
      await open(page);
      await field(page).waitFor();
    }));

  test("before a plan, a project that nobody called has no pill", () =>
    withBar({ scene: "lite-before" }, async (_view, page) => {
      await page.getByRole("button", { name: "Copy /lemon app" }).waitFor();
      assert.equal(await page.locator(".cv-pill").count(), 0);
    }));

  test("a large plan has the same bar, from the pill that sorts it", () =>
    withBar({ scene: "lite-big" }, async (_view, page) => {
      // The kind that is chosen keeps its ground beside the button.
      const grounds = await page
        .locator('.cv-b-filter button[aria-pressed="true"], .cv-b-filter .cv-message')
        .evaluateAll((all) => all.map((one) => getComputedStyle(one).backgroundColor));
      assert.equal(grounds.length, 2);
      assert.equal(grounds[0], grounds[1]);
      await page.locator(".cv-b-filter .cv-message").click();
      await bar(page).waitFor();
      assert.equal(await page.locator(".cv-b-filter").count(), 0);
      assert.deepEqual(await outside(page), []);
      await page.keyboard.press("Escape");
      await gone(page);
      await page.locator(".cv-b-filter").waitFor();
    }));

  test("the menu of the projects has a new task on the canvas", () =>
    withBar({}, async (_view, page) => {
      await page.locator(".bar-project, [aria-haspopup=menu]").first().click();
      const rows = page.getByRole("menuitem");
      await rows.filter({ hasText: "Open a folder…" }).waitFor();
      await rows.filter({ hasText: "New task…" }).click();
      await page.getByRole("dialog").waitFor();
    }));
});
