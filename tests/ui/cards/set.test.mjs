// A long set of questions with many choices (docs/desktop.md section 7.4 and docs/inside.md section 10): what is
// asked scrolls inside the card, which never grows past its place, and the row of the answer stays in
// sight. Everything can be read and answered, and all of it is sent together.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openAsks } from "../asks/page.ts";
import { openHarness } from "../harness.ts";
import { ALL, button, card, sent, STILL, withCards } from "./open.ts";
import { CHOICES, manyQuestions, oneOfMany, QUESTIONS, setOf } from "./rare.ts";
import { openOf } from "./table.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const open = (options, run) => withCards(harness, options, run);
const NARROW = { width: 480, height: 640 };
const SET = setOf("en");
/** The answer the tests give to a question: a choice further down each time, and two where it takes several. */
const placesOf = (i) => (SET[i].several ? [i % CHOICES, CHOICES - 1] : [(i * 5) % CHOICES]);
const answerTo = (i) => {
  const labels = [...new Set(placesOf(i))].map((place) => SET[i].options[place].label);
  return SET[i].several ? labels : labels[0];
};
const ANSWERS = Object.fromEntries(SET.map(({ text }, i) => [text, answerTo(i)]));

/** What does not hold of the card on screen, in words. */
const wrongWith = (page) =>
  page.evaluate(() => {
    const wrong = [];
    const card = document.querySelector(".cd-card");
    const asked = card.querySelector(".cd-asked");
    let panel = card.parentElement;
    while (panel && !/auto|scroll/.test(getComputedStyle(panel).overflowY))
      panel = panel.parentElement;
    const view = (panel ?? document.documentElement).getBoundingClientRect();
    const [box, end] = [card, card.querySelector(".cd-end")].map((one) =>
      one.getBoundingClientRect(),
    );
    const low = Math.min(view.bottom, innerHeight);
    if (box.height > low - Math.max(0, view.top) + 1)
      wrong.push("the card is higher than its place");
    if (box.bottom > low + 1) wrong.push(`the card ends ${box.bottom - low} px below its place`);
    if (end.top < box.top || end.bottom > low + 1) wrong.push("the answer is not in sight");
    if (asked.scrollWidth > asked.clientWidth) wrong.push("a choice is wider than the card");
    for (const one of asked.querySelectorAll("*")) {
      const { left, right, width } = one.getBoundingClientRect();
      if (width > 0 && (left < box.left || right > box.right))
        wrong.push(`${one.tagName} leaves the card`);
    }
    for (const one of card.querySelectorAll(".cd-end button"))
      if (one.scrollWidth > one.clientWidth) wrong.push(`${one.textContent} is cut`);
    return wrong;
  });
const isIn = (page, locator) =>
  locator.evaluate((one) => {
    const [box, around] = [one.closest("label") ?? one, one.closest(".cd-asked")].map((each) =>
      each.getBoundingClientRect(),
    );
    return box.top >= around.top - 1 && box.bottom <= around.bottom + 1;
  });
const boxesOf = (page) => card(page).locator("input:is([type=radio], [type=checkbox])");
/** Goes through the whole set with the mouse, and sends it. */
const answerAll = async (page, look = async () => {}) => {
  for (let i = 0; i < QUESTIONS; i++) {
    await card(page).getByRole("heading", { name: SET[i].text }).waitFor();
    assert.equal(await boxesOf(page).count(), CHOICES);
    await look(i);
    for (const place of new Set(placesOf(i))) await boxesOf(page).nth(place).check({ force: true });
    await look(i);
    await button(page, i < QUESTIONS - 1 ? "Next" : "Send answers").click();
  }
};

describe("a set of 12 questions with 9 choices each", { concurrency: 4 }, () => {
  for (const screen of ["canvas", "wide", "timeline", "one", "low"])
    for (const size of [undefined, NARROW])
      test(`is answered and sent, with the answer in sight all the way (${screen}${size ? ", narrow" : ""})`, () =>
        open(
          { ...openOf({ view: "ask" }, screen), ...(size && { size }), change: manyQuestions() },
          async (view, page) => {
            await answerAll(page, async (i) =>
              assert.deepEqual(await wrongWith(page), [], `question ${i + 1}`),
            );
            assert.deepEqual(await sent(view, "approval.decide"), {
              ...{ approval: "r-many", decision: "allow" },
              answers: ANSWERS,
            });
          },
        ));

  for (const language of ["en", "ko"])
    for (const screen of ["canvas", "timeline"])
      test(`one question alone with 9 choices scrolls too, and a press is the answer (${language}, ${screen})`, () =>
        open(
          {
            ...openOf({ view: "ask" }, screen),
            ...{ language, size: NARROW, change: oneOfMany(language) },
          },
          async (view, page) => {
            assert.deepEqual(await wrongWith(page), []);
            const [{ text, options }] = setOf(language);
            const last = card(page).locator(".cd-pick").last();
            await last.scrollIntoViewIfNeeded();
            assert.deepEqual(await wrongWith(page), []);
            await last.click();
            assert.deepEqual((await sent(view, "approval.decide")).answers, {
              [text]: options.at(-1).label,
            });
          },
        ));

  test("what is answered stays while the person scrolls and goes back", () =>
    open({ address: "pro:ask", size: NARROW, change: manyQuestions() }, async (_view, page) => {
      const asked = card(page).locator(".cd-asked");
      await boxesOf(page).nth(1).check({ force: true });
      await asked.evaluate((one) => (one.scrollTop = one.scrollHeight));
      await asked.evaluate((one) => (one.scrollTop = 0));
      assert.ok(await boxesOf(page).nth(1).isChecked());
      await button(page, "Next").click();
      await card(page).getByRole("textbox").fill("The last one");
      await asked.evaluate((one) => (one.scrollTop = 0));
      await button(page, "Next").click();
      await button(page, "Back").click();
      assert.equal(await card(page).getByRole("textbox").inputValue(), "The last one");
      await button(page, "Back").click();
      assert.ok(await boxesOf(page).nth(1).isChecked());
    }));

  test("the place stays where it is with an answer, and each question begins at its top", () =>
    open({ address: "pro:ask", size: NARROW, change: manyQuestions() }, async (_view, page) => {
      const asked = card(page).locator(".cd-asked");
      const top = () => asked.evaluate((one) => one.scrollTop);
      await asked.evaluate((one) => (one.scrollTop = one.scrollHeight));
      const before = await top();
      assert.ok(before > 50);
      await boxesOf(page).last().check({ force: true });
      await page.waitForTimeout(100);
      assert.equal(await top(), before);
      await button(page, "Next").click();
      await card(page).getByRole("heading", { name: SET[1].text }).waitFor();
      assert.equal(await top(), 0);
    }));

  test("Send answers goes back to the first one without an answer, and says so above the button", () =>
    open({ address: "lite:ask", size: NARROW, change: manyQuestions() }, async (view, page) => {
      await boxesOf(page).first().check({ force: true });
      for (let i = 1; i < QUESTIONS; i++) await button(page, "Next").click();
      await button(page, "Send answers").click();
      await card(page).getByRole("alert").getByText("Answer every question first.").waitFor();
      assert.ok(await card(page).getByRole("heading", { name: SET[1].text }).isVisible());
      await page.waitForTimeout(100);
      assert.deepEqual(await wrongWith(page), []);
      assert.equal((await view.calls("approval.decide")).length, 0);
    }));
});

describe("with the keys", { concurrency: 4 }, () => {
  for (const [address, size] of [
    ["lite:ask", NARROW],
    ["pro:ask", undefined],
  ])
    test(`the arrow keys go over all choices and bring each into view, Tab goes on (${address})`, () =>
      open({ address, ...(size && { size }), change: manyQuestions() }, async (_view, page) => {
        await boxesOf(page).first().focus();
        for (let i = 1; i < CHOICES; i++) {
          await page.keyboard.press("ArrowDown");
          assert.ok(await boxesOf(page).nth(i).isChecked());
          assert.ok(await isIn(page, boxesOf(page).nth(i)), `choice ${i + 1} is not in view`);
        }
        await page.keyboard.press("Tab");
        assert.ok(
          await card(page)
            .getByRole("textbox")
            .evaluate((one) => one === document.activeElement),
        );
        assert.ok(await isIn(page, card(page).getByRole("textbox")));
        await page.keyboard.press("Tab");
        assert.equal(await page.evaluate(() => document.activeElement.textContent), "Next");
        await page.keyboard.press("Enter");
        await card(page).getByRole("heading", { name: SET[1].text }).waitFor();
        assert.deepEqual(await wrongWith(page), []);
      }));

  test("Enter in the field goes on, and what is not answered has no key", () =>
    open({ address: "lite:ask", size: NARROW, change: manyQuestions() }, async (view, page) => {
      await card(page).getByRole("textbox").fill("The third column");
      await page.keyboard.press("Enter");
      await card(page).getByRole("heading", { name: SET[1].text }).waitFor();
      await page.keyboard.press("Alt+a");
      await page.waitForTimeout(100);
      assert.equal((await view.calls("approval.decide")).length, 0);
    }));
});

test("a screen reader hears the question, each of its choices and its place in the set", () =>
  open({ address: "lite:ask", size: NARROW, change: manyQuestions() }, async (_view, page) => {
    const group = card(page).getByRole("radiogroup", { name: SET[0].text });
    assert.equal(await group.getByRole("radio").count(), CHOICES);
    for (const { label } of SET[0].options)
      assert.equal(await group.getByRole("radio", { name: new RegExp(`^${label}`) }).count(), 1);
    assert.ok(await card(page).getByText(`1 of ${QUESTIONS}`).isVisible());
    await button(page, "Next").click();
    await button(page, "Next").click();
    const several = card(page).getByRole("group", { name: SET[2].text });
    assert.equal(await several.getByRole("checkbox").count(), CHOICES);
  }));

describe("in the screens", { concurrency: 4 }, () => {
  const PLACES = {
    canvas: { scene: "lite-now" },
    "canvas, narrow": { scene: "lite-now", size: NARROW },
    timeline: { scene: "pro-now" },
    "timeline, low": { scene: "pro-now", size: { width: 1100, height: 640 } },
    "large timeline": { scene: "pro-wide" },
    "large timeline, low": { scene: "pro-wide", size: { width: 960, height: 520 } },
    "timeline, narrow": { scene: "pro-now", size: NARROW },
  };
  for (const [place, options] of Object.entries(PLACES))
    for (const language of ["en", "ko"])
      test(`the card stays in its place (${place}, ${language})`, async () => {
        const view = await harness.open({ ...options, language, change: manyQuestions(language) });
        try {
          const { page } = view;
          await page.locator(".cd-card").waitFor();
          await page.waitForTimeout(STILL);
          for (let i = 0; i < 3; i++) {
            assert.deepEqual(await wrongWith(page), [], `question ${i + 1}`);
            await page.locator(".cd-end .ui-button-answer").click();
            await page.waitForTimeout(100);
          }
          assert.deepEqual(view.problems, []);
        } finally {
          await view.close();
        }
      });

  for (const height of [900, 700])
    for (const [set, change] of Object.entries({ "12 questions": manyQuestions, one: oneOfMany }))
      test(`above the large board it covers none of the times (${set}, ${height} px)`, async () => {
        const size = { width: 1440, height };
        const view = await harness.open({ scene: "pro-wide", size, change: change() });
        try {
          const { page } = view;
          await page.locator(".cd-card").waitFor();
          await page.waitForTimeout(STILL);
          assert.deepEqual(await wrongWith(page), []);
          const [card, clock] = await Promise.all(
            [".cd-card", ".tl-wide-board .tl-clock"].map((one) =>
              page.locator(one).first().boundingBox(),
            ),
          );
          const over = card.y + card.height - clock.y;
          assert.ok(over <= 0, `the card ends ${over} px below the times`);
          assert.deepEqual(view.problems, []);
        } finally {
          await view.close();
        }
      });
});

describe("the map and the workbench", { concurrency: 4 }, () => {
  for (const mode of ["lite", "pro"])
    for (const size of [undefined, NARROW])
      test(`it is answered and sent there too (${mode}${size ? ", narrow" : ""})`, async () => {
        const view = await openAsks(harness, {
          ...{ address: `${mode}:ask`, answers: ALL, change: manyQuestions() },
          ...(size && { size }),
        });
        try {
          const { page } = view;
          const asks = page.locator(".asks-card");
          for (let i = 0; i < QUESTIONS; i++) {
            await asks.getByRole("heading", { name: SET[i].text }).waitFor();
            const send = asks.getByRole("button", {
              name: i < QUESTIONS - 1 ? "Next" : "Send answers",
            });
            const boxes = asks.locator("input:is([type=radio], [type=checkbox])");
            assert.equal(await boxes.count(), CHOICES);
            for (const place of new Set(placesOf(i))) await boxes.nth(place).check({ force: true });
            assert.ok(
              await send.evaluate((one) => {
                const [box, around] = [one, one.closest(".asks")].map((each) =>
                  each.getBoundingClientRect(),
                );
                return box.bottom <= around.bottom && box.top >= around.top;
              }),
            );
            await send.click();
          }
          assert.deepEqual((await sent(view, "approval.decide")).answers, ANSWERS);
          assert.deepEqual(view.problems, []);
        } finally {
          await view.close();
        }
      });
});
