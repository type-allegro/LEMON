// The applied card of `My turn` (docs/canvas-timeline.md section 14): what a person applied on the card of
// the request stands in its place with the commit and the push, until it is put away or a new request of
// the same work comes. The rest of a partial approval stands below it.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { settled } from "../bench/open.ts";
import { COMMIT, HERE, holdsFocus, PAUSE, SCREENS, tabTo } from "../git/places.ts";
import { focused, sent, told } from "../git/window.mjs";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { answer, applied, APPROVE, detailOf, STILL, until, withApply } from "./open.ts";
import { inPlace, REST, textOf, WHOLE } from "./rest.ts";
import {
  approveAll,
  approvePart,
  approveRest,
  askOf,
  DONE,
  doneOf,
  restComes,
  toBench,
  withTurn,
} from "./turn.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const MADE = COMMIT.slice(0, 7);
const QUIET = "All steps are done";
const inTurn = (run, options = {}) => withTurn(harness, options, run);
const column = (page) => page.locator(".tl-rbody");
const seen = (page) => doneOf(page).getByRole("button", { name: "Got it" });

describe("My turn after an approval on its card", { concurrency: 2 }, () => {
  test("the files are committed and pushed there, by keys alone", () =>
    inTurn(async (view, page) => {
      const files = await approveAll(view);
      assert.equal(files.length, 14);
      const text = await textOf(column(page));
      assert.match(text, /Applied to main/);
      assert.match(text, /14 files/);
      assert.ok(!text.includes(QUIET), text);
      assert.equal(await askOf(page, WHOLE).count(), 0);
      // The pressed button is gone, and the focus is on what stands in its place.
      assert.ok(await holdsFocus(page, DONE));
      await page.waitForTimeout(PAUSE);
      await tabTo(page, `${DONE} textarea`);
      assert.equal(await page.evaluate(() => document.activeElement.value), "0.4");
      await page.keyboard.press("Control+Enter");
      await told(page, `Committed as ${MADE}`);
      const [commit, ...more] = await sent(view, "git.commit");
      assert.deepEqual(more, []);
      assert.deepEqual([commit.project, commit.message], [HERE, "0.4"]);
      assert.deepEqual([...commit.files].sort(), [...files].sort());
      await settled(view);
      assert.ok(await holdsFocus(page, DONE));
      await tabTo(page, `${DONE} .git-long`);
      assert.equal(await focused(page), "Push 1 commit to origin/main");
      await page.waitForTimeout(PAUSE);
      await page.keyboard.press("Enter");
      await page.locator(`${DONE} .git-ask`).waitFor();
      await page.waitForTimeout(PAUSE);
      await page.keyboard.press("Tab");
      assert.equal(await focused(page), "Push");
      await page.keyboard.press("Enter");
      await doneOf(page).getByText("Pushed to origin/main").waitFor();
      assert.deepEqual(await sent(view, "git.push"), [{ project: HERE }]);
      // It stays until the person puts it away.
      assert.equal(await doneOf(page).count(), 1);
    }));

  test("it is put away with one press, and the column says that all is done", () =>
    inTurn(async (view, page) => {
      await approveAll(view);
      await page.waitForTimeout(PAUSE);
      await seen(page).focus();
      await page.keyboard.press("Enter");
      await doneOf(page).waitFor({ state: "detached" });
      await column(page).getByText(QUIET).waitFor();
      await page.waitForTimeout(150);
      const lost = await page.evaluate(() => document.activeElement === document.body);
      assert.equal(lost, false, "the focus is not lost");
      assert.deepEqual(await sent(view, "git.commit"), []);
    }));

  test("the keys applied it from elsewhere: the focus stays there, and it is said", () =>
    inTurn(async (view, page) => {
      const tab = page.getByRole("tab", { name: "Changes" }).first();
      const back = page.locator(".tl-tabs button, .tl-tabs [role=tab]").first();
      await ((await tab.count()) > 0 ? tab : back).focus();
      const was = await focused(page);
      const files = (await detailOf(page)).files.map(({ path }) => path);
      const now = await page.evaluate(() => Date.now());
      const run = { id: WHOLE, successor: null, applied: { files, at: now } };
      await view.answer(APPROVE, { result: { run, files, episode: 1, rest: [] } });
      await page.keyboard.press("Alt+a");
      await page.waitForTimeout(100);
      await applied(view, files, now);
      await doneOf(page).waitFor();
      assert.equal(await focused(page), was);
      await told(page, "Applied to main");
    }));

  test("a new start of the window has no such card", () =>
    inTurn(async (view, page) => {
      await approveAll(view);
      await page.reload();
      await page.locator(".app-screen > *").first().waitFor({ state: "attached" });
      await toBench(view);
      assert.equal(await doneOf(page).count(), 0);
    }));

  test("it leaves when a new request of the same work comes, and not for another", () =>
    inTurn(
      async (view, page) => {
        await approveAll(view);
        const asks = (id, call) =>
          page.evaluate(
            ({ id, call, project }) => {
              const { requests } = window.harness.sample.state;
              const like = requests.find((one) => one.detail.kind === "apply");
              const tool = {
                ...{ kind: "tool", what: "command", name: "Bash", command: "npm test" },
                ...{ cwd: null, files: [], diff: null, input: {}, reason: null, connects: null },
                ...{ changes: null, undo: null, risk: [], rule: null },
              };
              return [
                ...requests,
                {
                  ...{ ...like, id, project, call, kind: "tool", via: "approval", state: "open" },
                  ...{ can: ["allow", "deny"], ended: null, at: Date.now() + 1000, detail: tool },
                  title: { code: "", args: {}, text: "Run npm test?" },
                },
              ];
            },
            { id, call, project: HERE },
          );
        await view.put({ requests: await asks("r-other", "cursor/t5") });
        await askOf(page, "r-other").waitFor();
        assert.equal(await doneOf(page).count(), 1);
        await view.put({ requests: await asks("r-own", "claude-code/t1") });
        await doneOf(page).waitFor({ state: "detached" });
      },
      {
        // The conversation that did the work.
        change: ({ state }) => {
          state.calls.find(({ id }) => id === "claude-code/t1").run = WHOLE;
        },
      },
    ));

  test("a refusal keeps the request, and folders that were moved are named on the card", () =>
    inTurn(async (view, page) => {
      await view.answer(APPROVE, inPlace("build"));
      const card = askOf(page, WHOLE);
      await card.locator(".ui-button-answer:not(:disabled)").click();
      const aside = card.getByRole("button", { name: "Move the folders aside and apply" });
      await aside.waitFor();
      assert.equal(await doneOf(page).count(), 0);
      await page.waitForTimeout(PAUSE);
      await approveAll(view, {
        button: "Move the folders aside and apply",
        moved: [["build", "build.moved"]],
      });
      assert.equal((await view.calls(APPROVE)).at(-1).aside, true);
      assert.match(await textOf(doneOf(page)), /1 folder stood in the way\. It has a new name:/);
      assert.deepEqual(await doneOf(page).locator(".ap-moved code").allInnerTexts(), [
        "build",
        "build.moved",
      ]);
    }));
});

describe("My turn after an approval in part", { concurrency: 2 }, () => {
  test("the card has the files that were applied, and the rest comes below it", () =>
    inTurn(async (view, page) => {
      const files = await approvePart(view);
      assert.equal(files.length, 11);
      const text = await textOf(doneOf(page));
      assert.match(text, /11 files/);
      assert.ok(!(await textOf(column(page))).includes(QUIET));
      await restComes(view);
      const [done, rest] = [doneOf(page), askOf(page, REST)];
      assert.equal(await done.count(), 1);
      const [above, below] = [await done.boundingBox(), await rest.boundingBox()];
      assert.ok(above.y + above.height <= below.y, "the rest stands below what was applied");
      assert.match(await textOf(rest), /Apply the rest: 0\.4/);
      // One button of the column comes first: that of the request.
      assert.equal(await column(page).locator(".ui-button-answer").count(), 1);
      // What was applied can still be committed, without the rest.
      await done.getByRole("button", { name: /^Commit$/ }).click();
      await told(page, `Committed as ${MADE}`);
      assert.deepEqual([...(await sent(view, "git.commit"))[0].files].sort(), [...files].sort());
      assert.equal(await rest.count(), 1);
    }));

  test("after the rest one card has all files, and one commit takes them", () =>
    inTurn(async (view, page) => {
      const files = await approvePart(view);
      await restComes(view);
      await approveRest(view);
      assert.equal(await doneOf(page).count(), 1);
      assert.match(await textOf(doneOf(page)), /14 files/);
      assert.equal(await page.locator(".tl-rbody .cd").count(), 0, "no request says it again");
      assert.ok(await holdsFocus(page, DONE));
      await page.waitForTimeout(PAUSE);
      await doneOf(page)
        .getByRole("button", { name: /^Commit$/ })
        .click();
      await told(page, `Committed as ${MADE}`);
      const [commit] = await sent(view, "git.commit");
      assert.equal(commit.files.length, 14);
      for (const file of files) assert.ok(commit.files.includes(file), file);
    }));

  test("putting it away leaves the request of the rest", () =>
    inTurn(async (view, page) => {
      await approvePart(view);
      await restComes(view);
      await seen(page).click();
      await doneOf(page).waitFor({ state: "detached" });
      assert.equal(await askOf(page, REST).count(), 1);
    }));

  test("the rest is discarded on its card, and what was applied stays", () =>
    inTurn(async (view, page) => {
      await approvePart(view);
      await restComes(view);
      const rest = askOf(page, REST);
      await rest.getByRole("button", { name: "Discard the rest" }).click();
      await page.waitForTimeout(PAUSE);
      await rest.getByRole("button", { name: "Discard the rest" }).click();
      await page.waitForTimeout(100);
      const [{ command: _, ...call }] = await view.calls("coderun.reject");
      assert.deepEqual(call, { run: REST });
      assert.equal(await doneOf(page).count(), 1);
    }));
});

for (const language of ["en", "ko"])
  for (const theme of ["light", "dark"])
    test(`nothing of the card is cut, ${language}, ${theme}`, () =>
      inTurn(
        async (view, page) => {
          await approvePart(view, 1);
          await restComes(view, 1);
          assert.deepEqual(await measure(page, { within: ".tl-rbody", quiet: ":disabled" }), []);
          assert.deepEqual(await measureControls(page, { within: ".tl-rbody" }), []);
        },
        { language, theme },
      ));

test("the canvas has no such card: its page says what was applied", () =>
  withApply(harness, SCREENS.canvas, {}, async (view, page) => {
    await until(page, SCREENS.canvas, true);
    const files = (await detailOf(page)).files.map(({ path }) => path);
    const now = await page.evaluate(() => Date.now());
    await answer(page, SCREENS.canvas).click();
    await applied(view, files, now);
    await page.getByRole("heading", { name: "Applied to main" }).waitFor();
    await page.waitForTimeout(STILL);
    assert.equal(await doneOf(page).count(), 0);
  }));
