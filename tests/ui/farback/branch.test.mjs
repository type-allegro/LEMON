// `New branch from here` in the folder of a paired computer (docs/canvas-timeline.md section 15.5): what
// goes to its host, what stands there of the branch, and that a task begins on that computer.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { made, MADE, refused, THEN } from "../bench/branched.ts";
import { pass, settled } from "../bench/open.ts";
import { button, clock, word } from "../bench/words.ts";
import { openHarness } from "../harness.ts";
import {
  answers,
  BRANCH,
  buttonsOf,
  goes,
  heard,
  HERE,
  listen,
  NAS,
  partOf,
  preview,
  sent,
  THERE,
  UNDO,
  withBack,
} from "./there.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Two presses that are closer to each other count as one (ui/state/decide.ts). */
const NEXT = 750;
const within = (options, run) => withBack(harness, options, run);
const branch = (part) =>
  part.getByRole("button", { name: "New branch from here on nas", exact: true });
const answer = (part) => part.locator(".tl-rw-made");
const textOf = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const chosenAt = (page) =>
  page.evaluate(async () => (await window.harness.app.timeline()).useTimeline.getState().at);

describe("the branch there", { concurrency: 2 }, () => {
  test("is asked for once, of that computer alone, with what an undo there would do", () =>
    within({}, async (view, page) => {
      const at = await chosenAt(page);
      assert.deepEqual(await sent(view, "branch.at"), []);
      await branch(partOf(view)).dblclick();
      await answer(partOf(view)).waitFor();
      assert.deepEqual(await sent(view, "branch.at"), [[NAS.ref, { project: THERE, ...UNDO }]]);
      assert.deepEqual(await sent(view, "revert.apply"), []);
      // The folder there is left alone, and so is the moment.
      assert.equal(await chosenAt(page), at);
      assert.equal(await clock(page), THEN);
      assert.deepEqual(await buttonsOf(partOf(view)), [
        ["Go back to here on nas", true],
        ["New branch from here on nas", true],
      ]);
    }));

  test("stands in the part of its computer, and has no way to a task here", () =>
    within({}, async (view, page) => {
      await branch(partOf(view)).click();
      await answer(partOf(view)).waitFor();
      assert.equal(
        await textOf(answer(partOf(view))),
        `New branch ${BRANCH.branch} It differs from the folder in 2 files. The folder is as it was. Work on this branch starts on nas.`,
      );
      assert.equal(await page.locator(".tl-rw-made").count(), 1);
      assert.equal(await button(page, "en", "time.branch.task").count(), 0);
      assert.equal(await answer(partOf(view)).getByRole("button").count(), 0);
    }));

  test("stands beside the one that was made here, each in its own part", () =>
    within({ answers: { "branch.at": made() } }, async (view, page) => {
      await branch(partOf(view)).click();
      await answer(partOf(view)).waitFor();
      await pass(page, NEXT);
      await button(page, "en", "time.branch.here").click();
      await page.locator(".tl-rw > .tl-rw-made").waitFor();
      assert.deepEqual(await page.locator(".tl-rw-made code").allInnerTexts(), [
        MADE.branch,
        BRANCH.branch,
      ]);
      assert.deepEqual(await sent(view, "branch.at"), [
        [NAS.ref, { project: THERE, ...UNDO }],
        [null, { project: HERE, preview: "undo-1", digest: "d-1" }],
      ]);
      // The folder here has its button still.
      assert.equal(await button(page, "en", "time.branch.task").count(), 1);
    }));

  test("comes into view as a whole", () =>
    within({}, async (view, page) => {
      await branch(partOf(view)).click();
      await answer(partOf(view)).waitFor();
      const column = await page.locator(".tl-right").boundingBox();
      const box = await answer(partOf(view)).boundingBox();
      assert.ok(box.y >= column.y && box.y + box.height <= column.y + column.height);
    }));

  test("is kept until the window closes, also while its computer is away", () =>
    within({}, async (view, page) => {
      await branch(partOf(view)).click();
      await answer(partOf(view)).waitFor();
      await button(page, "en", "time.tab.changes").click();
      await page.locator(".tl-rw").waitFor({ state: "detached" });
      await button(page, "en", "time.tab.time").click();
      await answer(partOf(view)).waitFor();
      await goes(view, NAS, "away");
      await settled(view);
      assert.equal(await answer(partOf(view)).locator("code").innerText(), BRANCH.branch);
      assert.equal((await sent(view, "branch.at")).length, 1);
    }));

  test("says that it waits, holds the focus, and the folder here can go on", () =>
    within({ there: { "branch.at": { never: true } } }, async (view, page) => {
      await branch(partOf(view)).focus();
      await page.keyboard.press("Enter");
      const waits = partOf(view).getByText(word("en", "time.branch.busy"), { exact: true });
      await waits.waitFor();
      assert.deepEqual(await buttonsOf(partOf(view)), [
        ["Go back to here on nas", false],
        ["Making the branch on nas…", false],
      ]);
      assert.equal(
        await page.evaluate(() => document.activeElement?.ariaLabel),
        "Making the branch on nas…",
      );
      await pass(page, NEXT);
      await page.keyboard.press("Enter");
      assert.equal((await sent(view, "branch.at")).length, 1);
      assert.ok(await button(page, "en", "time.branch.here").isEnabled());
    }));

  test("that its host refuses says why there, and the next press asks with a new preview", () => {
    const why = "git did not answer in time. No branch was made.";
    return within({ there: { "branch.at": refused(why) } }, async (view, page) => {
      await answers(view, NAS, "revert.preview", preview({ id: "undo-later" }));
      await branch(partOf(view)).click();
      await partOf(view).getByRole("status").getByText(why).waitFor();
      assert.equal(await page.locator(".tl-rw").getByText(why).count(), 1);
      await settled(view);
      await answers(view, NAS, "branch.at", { result: BRANCH });
      await pass(page, NEXT);
      await branch(partOf(view)).click();
      await answer(partOf(view)).waitFor();
      assert.equal(await page.getByText(why).count(), 0);
      assert.deepEqual(
        (await sent(view, "branch.at")).map(([to, params]) => [to, params.preview]),
        [
          [NAS.ref, UNDO.preview],
          [NAS.ref, "undo-later"],
        ],
      );
    });
  });
});

const SAID = {
  en: `Made the branch ${BRANCH.branch} on nas. It differs from the folder in 2 files. The folder is as it was.`,
  ko: `nas에 ${BRANCH.branch} 브랜치를 만들었습니다. 파일 2개가 폴더와 다릅니다. 폴더는 그대로입니다.`,
};
const TASK = {
  en: "Work on this branch starts on nas.",
  ko: "이 브랜치의 작업은 nas에서 시작합니다.",
};
for (const language of ["en", "ko"])
  test(`a screen reader is told once of the branch and of its computer: ${language}`, () =>
    within({ language }, async (view, page) => {
      await listen(page);
      await partOf(view).getByRole("button").nth(1).click();
      await answer(partOf(view)).waitFor();
      assert.ok(await answer(partOf(view)).getByText(TASK[language], { exact: true }).isVisible());
      await pass(page, 1500);
      assert.deepEqual(await heard(page), [SAID[language]]);
    }));
