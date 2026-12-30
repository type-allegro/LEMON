// The card of a result whose approval left files out, and of an approval that a folder stands in the way of
// (docs/canvas-timeline.md section 14, docs/inside.md sections 5 and 10), on the canvas and in the timeline.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { inPlace } from "../apply/rest.ts";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { button, card, isFocused, PAUSE, PLACES, STILL, withCards } from "./open.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const APPROVE = "coderun.approve";
const REJECT = "coderun.reject";
const TAKEN = { result: {} };
const LEFT = ["src/io/csv.mjs", "test/csv.test.mjs"];
const BEFORE = [
  "src/core/dates.mjs",
  "packages/reports/src/generated/templates/monthly/summary/of/all/months/total.mjs",
];

/** The request of a rest stands in the place of the first one. */
const ofRest = (left) => (sample) => {
  const [first, ...others] = sample.state.requests;
  sample.state.requests = [
    {
      ...{ ...first, id: "run-rest", kind: "apply", via: "run", can: ["allow", "later"] },
      ...{ offers: [], call: null, session: null },
      title: { code: "ask.title.apply", args: { title: "CSV import" }, text: "Apply: CSV import" },
      detail: {
        ...{ kind: "apply", run: "run-rest", changed: false, blocked: null, shared: [] },
        checks: { code: "ask.checks.tests", args: { count: 53 }, text: "53 checks passed" },
        files: left.map((path) => ({ path, added: 4, removed: 1, reason: null })),
        rest: { of: "run-csv", applied: BEFORE, files: left },
      },
    },
    ...others,
  ];
};
const sent = async (view, method) =>
  (await view.calls(method)).map(({ command, ...params }) => {
    assert.match(String(command), /^[0-9a-f-]{36}$/);
    return params;
  });
const textOf = async (page) => (await card(page).innerText()).replace(/\s+/g, " ");

const everywhere = (name, run, { left = LEFT, preview = {}, ...options } = {}) => {
  for (const [place, { mode, hash }] of Object.entries(PLACES))
    test(`${name} (${place})`, () =>
      withCards(
        harness,
        {
          ...{ address: `${mode}:ask`, hash, change: ofRest(left), ...options },
          answers: {
            "coderun.preview": { result: { files: [], digest: "d-rest", ...preview } },
            ...{ [APPROVE]: TAKEN, [REJECT]: TAKEN },
          },
        },
        (view, page) => run(view, page, mode),
      ));
};

describe("the card of a rest", { concurrency: 3 }, () => {
  everywhere("says whose rest it is, and opens to what was applied before", async (view, page) => {
    const text = await textOf(page);
    assert.match(text, /Apply the rest: CSV import/);
    assert.match(text, /2 files were applied before/);
    const names = button(page, "2 files were applied before");
    await names.focus();
    await page.keyboard.press("Enter");
    assert.equal(await names.getAttribute("aria-expanded"), "true");
    assert.deepEqual(await card(page).locator(".ap-before code").allInnerTexts(), BEFORE);
    assert.deepEqual(await view.calls(APPROVE), []);
  });

  everywhere("Apply the rest sends its Run once", async (view, page) => {
    await button(page, /^Apply the rest/).dblclick();
    await page.waitForTimeout(PAUSE);
    assert.deepEqual(await sent(view, APPROVE), [{ run: "run-rest", digest: "d-rest" }]);
  });

  everywhere("Discard the rest asks first, and Escape takes it back", async (view, page) => {
    await button(page, "Discard the rest").focus();
    await page.keyboard.press("Enter");
    await card(page)
      .getByText("The 2 files that are left go away. What was applied stays.")
      .waitFor();
    assert.equal(await button(page, /^Apply the rest/).count(), 0);
    await isFocused(page, "button");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Cancel");
    await page.keyboard.press("Escape");
    await button(page, /^Apply the rest/).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Discard the rest");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(STILL);
    assert.deepEqual(await view.calls(REJECT), []);
    await button(page, "Discard the rest").focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(100);
    assert.deepEqual(await sent(view, REJECT), [{ run: "run-rest" }]);
    assert.deepEqual(await view.calls(APPROVE), []);
  });

  everywhere(
    "with one file it is one file",
    async (_, page) => {
      await button(page, "Discard the rest").click();
      await card(page).getByText("The 1 file that is left goes away.").waitFor();
    },
    { left: LEFT.slice(0, 1) },
  );
});

describe("a folder in the way", { concurrency: 3 }, () => {
  everywhere("offers to move it aside, and sends the same approval again", async (view, page) => {
    const aside = button(page, "Move the folders aside and apply");
    assert.equal(await aside.count(), 0);
    await view.answer(APPROVE, inPlace("build"));
    await button(page, /^Apply the rest/).click();
    await aside.waitFor();
    assert.match(await textOf(page), /A folder stands where this task writes a file: build\//);
    await page.waitForTimeout(PAUSE);
    await view.answer(APPROVE, TAKEN);
    await aside.focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(100);
    const [first, second, ...more] = await sent(view, APPROVE);
    assert.deepEqual(more, []);
    assert.deepEqual(second, { ...first, aside: true });
  });

  everywhere(
    "stays on for a folder that the preview names, as the real host does",
    async (view, page) => {
      const aside = button(page, "Move the folders aside and apply");
      await view.answer(APPROVE, inPlace("build"));
      assert.doesNotMatch(await textOf(page), /other changes/);
      await button(page, /^Apply the rest/).click();
      await aside.waitFor();
      await page.waitForTimeout(PAUSE);
      assert.equal(await aside.isEnabled(), true);
      await view.answer(APPROVE, TAKEN);
      await aside.click();
      await page.waitForTimeout(100);
      const [first, second, ...more] = await sent(view, APPROVE);
      assert.deepEqual(more, []);
      assert.deepEqual(second, { ...first, aside: true });
    },
    { preview: { changed: ["build/"] } },
  );

  everywhere("another refusal has no such button", async (view, page) => {
    await view.answer(APPROVE, { error: { code: null, message: "The folder is not there." } });
    await button(page, /^Apply the rest/).click();
    await card(page).getByText("The folder is not there.").waitFor();
    assert.equal(await button(page, "Move the folders aside and apply").count(), 0);
  });
});

describe("nothing of the card is cut", { concurrency: 3 }, () => {
  for (const [place, { mode, hash }] of Object.entries(PLACES))
    for (const language of ["en", "ko"])
      for (const theme of ["light", "dark"])
        test(`${place}, ${language}, ${theme}`, () =>
          withCards(
            harness,
            {
              ...{ address: `${mode}:ask`, hash, language, theme, change: ofRest(LEFT) },
              answers: {
                "coderun.preview": { result: { files: [], digest: "d-rest" } },
                [APPROVE]: inPlace("build", "dist/reports"),
              },
            },
            async (_, page) => {
              const look = async () => {
                const within = ".page-side";
                assert.deepEqual(await measure(page, { within, quiet: ":disabled" }), []);
                assert.deepEqual(await measureControls(page, { within }), []);
              };
              await look();
              await button(page, /^(2 files were applied before|먼저 적용한 파일 2개)$/).click();
              await button(page, /^(Apply the rest|나머지 적용)/).click();
              await button(
                page,
                /^(Move the folders aside and apply|폴더를 옆으로 옮기고 적용)$/,
              ).waitFor();
              await look();
              await button(page, /^(Discard the rest|나머지 버리기)$/).click();
              await page.waitForTimeout(STILL);
              await look();
            },
          ));
});
