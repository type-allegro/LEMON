// What a partial approval leaves out waits as `Apply the rest`, on the canvas and in the timeline
// (docs/canvas-timeline.md section 14, docs/inside.md section 5): the sentence before it, the page of the
// result that was applied in part, and the request of the rest with its answers.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import {
  answer,
  APPROVE,
  detailOf,
  PAUSE,
  PREVIEW,
  previewsOf,
  request,
  SCREENS,
  STILL,
  until,
  withApply,
} from "./open.ts";
import {
  buttonsOf,
  cardOf,
  goesOn,
  RECHECK,
  REJECT,
  REST,
  RESUME,
  textOf,
  WHOLE,
  withRest,
} from "./rest.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** What went to a method, without the ID each has as a command of its own. */
const sent = async (view, method) =>
  (await view.calls(method)).map(({ command, ...params }) => {
    assert.match(String(command), /^[0-9a-f-]{36}$/);
    return params;
  });
const focused = (page) =>
  page.evaluate(() => {
    const now = document.activeElement;
    return now?.matches("article") ? "the card" : (now?.firstChild?.textContent ?? "");
  });
/** What was said to a screen reader. */
const told = (page, text) =>
  page.locator(".ui-unseen[aria-live]").getByText(text).waitFor({ state: "attached" });
const CHANGING = [APPROVE, REJECT, RECHECK, RESUME];

for (const [name, screen] of Object.entries(SCREENS))
  describe(`the ${name}`, { concurrency: 2 }, () => {
    const isTimeline = name === "timeline";
    const inRest = (options, run) =>
      withRest(harness, screen, options, (view, page) => run(view, page, cardOf(page, screen)));
    const button = (page, label) =>
      cardOf(page, screen).getByRole("button", { name: label, exact: true });
    const title = (page) => cardOf(page, screen).getByRole("heading").innerText();
    /** `Choose one by one` shows the boxes of the timeline. */
    const off = async (page, at) => {
      if (isTimeline) await button(page, "Choose one by one").click();
      await page.getByRole("checkbox").nth(at).click();
    };

    // ---- before a partial approval --------------------------------------------------------------

    for (const [language, one, many] of [
      [
        "en",
        "Left out: README.md. It waits as “Apply the rest”.",
        "Left out: README.md, csv.mjs, csv.test.mjs, dates.mjs. They wait as “Apply the rest”.",
      ],
      [
        "ko",
        "제외한 파일: README.md. “나머지 적용” 요청으로 남습니다.",
        "제외한 파일: README.md, csv.mjs, csv.test.mjs, dates.mjs. “나머지 적용” 요청으로 남습니다.",
      ],
    ])
      test(`a choice says that the files left out wait, ${language}`, () =>
        withApply(harness, screen, { language }, async (view, page) => {
          const parts = await previewsOf(view);
          await until(page, screen, true);
          const card = request(page, screen);
          assert.doesNotMatch(await textOf(card), /Left out|제외한/);
          await view.answer(PREVIEW, parts([]));
          if (isTimeline)
            await card.getByRole("button", { name: /^(Choose one by one|하나씩 고르기)$/ }).click();
          await page.getByRole("checkbox").nth(1).click();
          await card.getByText(one, { exact: true }).waitFor();
          await page.getByRole("checkbox").nth(2).click();
          await card.getByText(many.split(":")[0]).waitFor();
          const text = await textOf(card);
          const [, files] = /: (.*?)\. /.exec(many);
          for (const file of files.split(", ")) assert.ok(text.includes(file), `${file}: ${text}`);
          assert.ok(text.includes(many.slice(many.indexOf(". ") + 2)), text);
          assert.doesNotMatch(text, /go away|goes away|없어|사라/);
          for (const method of CHANGING) assert.deepEqual(await view.calls(method), []);
        }));

    // ---- the page of the result that was applied in part ----------------------------------------

    test("the applied page says how many files wait, and leads to their request", () =>
      inRest({ on: "whole" }, async (view, page, card) => {
        const title = card.getByRole("heading", {
          name: "Applied the selected changes",
          exact: true,
        });
        assert.equal(await title.count(), 1);
        assert.match(await textOf(card), /3 files are waiting as “Apply the rest”/);
        assert.match(await textOf(card), /11 files/);
        // A feature of which some files wait has only the others here.
        const shown = await page.locator(screen.view).innerText();
        assert.match(shown, /budget\.mjs/);
        assert.doesNotMatch(shown, /budget\.test\.mjs/);
        await button(page, "See the rest").focus();
        await page.keyboard.press("Enter");
        await card.getByRole("heading", { name: "Apply the rest: 0.4" }).waitFor();
        // The button is gone, and the focus is on the request that came with the press.
        await page.waitForTimeout(150);
        assert.equal(await focused(page), "the card");
        assert.equal(await cardOf(page, screen).getAttribute("data-request"), REST);
        for (const method of CHANGING) assert.deepEqual(await view.calls(method), []);
      }));

    test("one file that waits is one file", () =>
      inRest({ on: "whole", left: 1 }, async (_, __, card) => {
        assert.match(await textOf(card), /1 file is waiting as “Apply the rest”/);
      }));

    for (const [stage, says] of [
      ["applied", "3 files of the rest were applied at 14:55"],
      ["discarded", "3 files of the rest were discarded at 14:55"],
    ])
      test(`a rest that was ${stage} is said with its time, without a button`, () =>
        inRest({ on: "whole", stage }, async (_, page, card) => {
          const text = await textOf(card);
          assert.ok(text.includes(says), text);
          assert.match(text, /Applied/);
          assert.equal(await button(page, "See the rest").count(), 0);
        }));

    test("the applied page hears what became of the rest", () =>
      inRest({ on: "whole" }, async (view, page, card) => {
        await goesOn(view, { scene: screen.scene, stage: "applied" });
        await card.getByText("3 files of the rest were applied at 14:55").waitFor();
        assert.equal(await button(page, "See the rest").count(), 0);
      }));

    // ---- the request of a rest ------------------------------------------------------------------

    test("the request says whose rest it is, and opens to what was applied before", () =>
      inRest({ left: 3 }, async (view, page, card) => {
        assert.equal(await title(page), "Apply the rest: 0.4");
        const all = await textOf(page.locator(screen.view));
        for (const file of ["budget.test.mjs", "csv.test.mjs", "table.mjs"])
          assert.ok(all.includes(file), file);
        assert.ok(!all.includes("README.md"), all);
        assert.match(all, /\+34.{0,12}[−-]3|\+25.*\+5.*\+4/);
        const names = button(page, "11 files were applied before");
        assert.equal(await names.getAttribute("aria-expanded"), "false");
        await names.focus();
        await page.keyboard.press("Enter");
        assert.equal(await names.getAttribute("aria-expanded"), "true");
        const listed = await card.locator(".ap-before li").allInnerTexts();
        assert.equal(listed.length, 11);
        assert.ok(listed.includes("README.md"), listed.join());
        await page.keyboard.press("Enter");
        assert.equal(await card.locator(".ap-before li").count(), 0);
        for (const method of CHANGING) assert.deepEqual(await view.calls(method), []);
      }));

    test("a long name ends with an ellipsis and has its whole text as a tip", () =>
      inRest(
        { left: 1, deep: "packages/reports/src/generated/templates/monthly/summary/of/all/" },
        async (_, page, card) => {
          await page.setViewportSize({ width: 480, height: 640 });
          await button(page, "13 files were applied before").click();
          const name = card.locator(".ap-before li .ui-cut", { hasText: "bench/report.mjs" });
          await name.scrollIntoViewIfNeeded();
          assert.ok(await name.evaluate((one) => one.scrollWidth > one.clientWidth));
          assert.equal(
            await name.evaluate((one) => getComputedStyle(one).textOverflow),
            "ellipsis",
          );
          await name.hover();
          await page
            .locator(".ui-tooltip")
            .getByText(/^packages.*bench\/report\.mjs$/)
            .waitFor();
        },
      ));

    test("all of the rest is applied once, with the digest of its preview", () =>
      inRest({ left: 1 }, async (view, page, card) => {
        await until(page, screen, true);
        const names = await buttonsOf(card);
        assert.ok(names.includes("Apply the rest") && names.includes("Discard the rest"));
        assert.ok(names.includes("1 file") === false, names.join());
        assert.equal(await card.locator(".ui-button-answer").count(), 1);
        await button(page, /^Apply the rest/).dblclick();
        await page.waitForTimeout(PAUSE);
        assert.deepEqual(await sent(view, APPROVE), [{ run: REST, digest: "d-rest" }]);
      }));

    test("a part of the rest can be chosen, and its rest waits again", () =>
      inRest({ left: 6 }, async (view, page, card) => {
        await until(page, screen, true);
        const { rest } = await view.page.evaluate(
          (id) => window.harness.sample.state.requests.find((one) => one.id === id).detail,
          REST,
        );
        const files = rest.files.filter((path) => path !== "test/budget.test.mjs");
        await view.answer(PREVIEW, { result: { files: [], digest: "d-part" } });
        await off(page, 0);
        await card.getByText("Left out: budget.test.mjs. It waits as “Apply the rest”.").waitFor();
        await until(page, screen, true);
        assert.deepEqual((await view.calls(PREVIEW)).at(-1), { run: REST, files });
        await answer(page, screen).click();
        await page.waitForTimeout(100);
        assert.deepEqual(await sent(view, APPROVE), [{ run: REST, digest: "d-part", files }]);
      }));

    test("Alt A applies the rest, and not while the question stands", () =>
      inRest({}, async (view, page) => {
        await until(page, screen, true);
        await button(page, "Discard the rest").click();
        await page.waitForTimeout(STILL);
        await page.keyboard.press("Alt+a");
        await page.waitForTimeout(100);
        assert.deepEqual(await view.calls(APPROVE), []);
        await button(page, "Cancel").click();
        await page.keyboard.press("Alt+a");
        await page.waitForTimeout(100);
        assert.deepEqual(await sent(view, APPROVE), [{ run: REST, digest: "d-rest" }]);
      }));

    // ---- discarding it --------------------------------------------------------------------------

    test("Discard the rest asks once in its place, by keys alone", () =>
      inRest({ left: 1 }, async (view, page, card) => {
        const discard = button(page, "Discard the rest");
        await discard.focus();
        await page.keyboard.press("Enter");
        await card
          .getByText("The 1 file that is left goes away. What was applied stays.")
          .waitFor();
        assert.deepEqual(
          (await buttonsOf(card)).filter((one) => !/before/.test(one)),
          ["Discard the rest", "Cancel"],
        );
        // The button that changes nothing has the focus, and both ways back give it to where it was.
        assert.equal(await focused(page), "Cancel");
        await page.keyboard.press("Escape");
        await card.getByText("goes away").waitFor({ state: "detached" });
        assert.equal(await focused(page), "Discard the rest");
        assert.equal(await page.locator(screen.view).count(), 1);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(STILL);
        await page.keyboard.press("Enter");
        assert.equal(await focused(page), "Discard the rest");
        assert.deepEqual(await view.calls(REJECT), []);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(STILL);
        await page.keyboard.press("Shift+Tab");
        assert.equal(await focused(page), "Discard the rest");
        await page.keyboard.press("Enter");
        await page.waitForTimeout(100);
        assert.deepEqual(await sent(view, REJECT), [{ run: REST }]);
        assert.deepEqual(await view.calls(APPROVE), []);
      }));

    test("a double click on Discard the rest is no answer to its question", () =>
      inRest({}, async (view, page, card) => {
        await button(page, "Discard the rest").dblclick();
        await card.getByText("The 3 files that are left go away.").waitFor();
        await page.waitForTimeout(PAUSE);
        assert.deepEqual(await view.calls(REJECT), []);
      }));

    test("a discarded rest is said, and what was applied stays", () =>
      inRest({}, async (view, page, card) => {
        await button(page, "Discard the rest").focus();
        await page.keyboard.press("Enter");
        await page.waitForTimeout(STILL);
        await button(page, "Discard the rest").focus();
        await page.keyboard.press("Enter");
        await page.waitForTimeout(100);
        await goesOn(view, { scene: screen.scene, stage: "discarded" });
        await card.getByRole("heading", { name: "Discarded the rest" }).waitFor();
        const text = await textOf(card);
        assert.match(text, /3 files of the rest were discarded at 14:55/);
        assert.match(text, /What was applied stays\./);
        assert.deepEqual(
          (await buttonsOf(card)).filter((one) => !/before/.test(one)),
          [],
        );
        assert.equal(await focused(page), "the card");
        await told(page, /Apply the rest: 0\.4/);
      }));

    test("a refusal to discard is said beside the buttons", () =>
      inRest(
        { answers: { [REJECT]: { error: { message: "This task has ended." } } } },
        async (view, page, card) => {
          await button(page, "Discard the rest").click();
          await page.waitForTimeout(PAUSE);
          await button(page, "Discard the rest").click();
          await card.getByRole("alert").waitFor();
          assert.equal((await view.calls(REJECT)).length, 1);
        },
      ));

    // ---- a rest that has no answer now ----------------------------------------------------------

    test("while the rest is checked the page says so and has no answer", () =>
      inRest({ stage: "checking" }, async (view, page, card) => {
        assert.equal(await title(page), "Checking the result on the folder as it is now…");
        const names = await buttonsOf(card);
        assert.deepEqual(
          names.filter((one) => !/applied before/.test(one)),
          [],
        );
        assert.equal(await page.getByRole("checkbox").count(), 0);
        // The files are there with their lines, which are those of the result they were left out of.
        assert.match(await textOf(page.locator(screen.view)), /budget\.test\.mjs/);
        assert.match(await textOf(page.locator(screen.view)), /\+25/);
        assert.deepEqual(await view.calls(PREVIEW), []);
        await page.keyboard.press("Alt+a");
        await goesOn(view, { scene: screen.scene, stage: "asked" });
        await until(page, screen, true);
        assert.equal(await title(page), "Apply the rest: 0.4");
        for (const method of CHANGING) assert.deepEqual(await view.calls(method), []);
      }));

    for (const [stage, why, method] of [
      ["unfit", "The result of copy a does not apply on the new base.", RECHECK],
      ["failed", "npm test failed", RECHECK],
      ["interrupted", "Interrupted", RESUME],
    ])
      test(`a rest that is ${stage} says why, and is looked at again`, () =>
        inRest({ stage }, async (view, page, card) => {
          assert.equal(await title(page), "The rest cannot be applied now");
          assert.ok((await textOf(card)).includes(why), await textOf(card));
          assert.deepEqual(
            (await buttonsOf(card)).filter((one) => !/before/.test(one)),
            ["Check again", "Discard the rest"],
          );
          assert.equal(await card.locator(".ui-button-answer, .ui-button-main").count(), 0);
          await button(page, "Check again").click();
          await page.waitForTimeout(100);
          assert.deepEqual(await sent(view, method), [{ run: REST }]);
        }));

    test("a rest that does not fit can be discarded", () =>
      inRest({ stage: "unfit" }, async (view, page) => {
        await button(page, "Discard the rest").click();
        await page.waitForTimeout(PAUSE);
        await button(page, "Discard the rest").click();
        await page.waitForTimeout(100);
        assert.deepEqual(await sent(view, REJECT), [{ run: REST }]);
      }));

    test("a rest whose folder changed is checked again, as any result", () =>
      inRest({ stage: "blocked" }, async (view, page, card) => {
        assert.equal(await title(page), "Apply the rest: 0.4");
        assert.ok(await answer(page, screen).isDisabled());
        assert.match(await textOf(page.locator(screen.view)), /The project folder changed/);
        await button(page, "Check again").click();
        await page.waitForTimeout(100);
        assert.deepEqual(await sent(view, RECHECK), [{ run: REST }]);
        assert.ok((await buttonsOf(card)).includes("Discard the rest"));
      }));

    test("a rest that was applied reads as applied", () =>
      inRest({ stage: "applied" }, async (_, page, card) => {
        assert.match(await title(page), /^Applied to main$/);
        assert.match(await textOf(card), /3 files/);
        assert.equal(await button(page, "See the rest").count(), 0);
        assert.equal(await button(page, "Discard the rest").count(), 0);
      }));

    test("Escape leads back from the page of the rest", () =>
      inRest({}, async (view, page) => {
        await page.keyboard.press("Escape");
        await page.locator(screen.view).waitFor({ state: "detached" });
        for (const method of CHANGING) assert.deepEqual(await view.calls(method), []);
      }));

    test("a host that is away has no answer of a rest", () =>
      inRest({}, async (view, page) => {
        await until(page, screen, true);
        await view.send({ type: "host", host: { state: "away" } });
        await until(page, screen, false);
        assert.ok(await button(page, "Discard the rest").isDisabled());
      }));

    test("in Korean the title, the answers and the question are the same request", () =>
      inRest({ language: "ko", left: 2 }, async (_, page, card) => {
        assert.equal(await title(page), "나머지 적용: 0.4");
        const names = await buttonsOf(card);
        for (const one of ["나머지 적용", "나머지 버리기", "먼저 적용한 파일 12개"])
          assert.ok(names.includes(one), names.join());
        await button(page, "나머지 버리기").click();
        await card
          .getByText("남은 파일 2개가 없어집니다. 적용한 변경은 그대로 남습니다.")
          .waitFor();
      }));
  });

test("the request of the whole result has no part of a rest", () =>
  withApply(harness, SCREENS.canvas, {}, async (view, page) => {
    const { run, rest } = await detailOf(page);
    assert.deepEqual([run, rest], [WHOLE, undefined]);
    assert.doesNotMatch(await textOf(request(page, SCREENS.canvas)), /rest|before/);
  }));
