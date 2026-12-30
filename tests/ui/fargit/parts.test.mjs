// The parts of git and the check command for the folder of a paired computer (docs/inside.md section 9.3,
// docs/canvas-timeline.md section 15.4), alone on a page: every state says what it says here, below the
// name of the computer, and nothing of it can be pressed while that is away.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { measure, measureControls } from "../measure.ts";
import { pause, STATES } from "../git/states.ts";
import { linesOf, settled, windows } from "../git/window.mjs";
import {
  askedOf,
  askedThere,
  AWAY,
  comesBack,
  goesAway,
  keyAt,
  liveIn,
  LONG,
  NAS,
  pressAll,
} from "./there.ts";

const open = windows();
const placeOf = (state, computer = NAS) => `[data-piece="${keyAt(computer, state)}"] > div`;
const part = (page, state, computer) => page.locator(placeOf(state, computer));
const GROUPS = {
  commit: ["commit"],
  push: ["push", "pull", "choose"],
  branches: ["branches"],
  preview: ["preview"],
  checks: ["checks"],
};
const statesOf = (group) =>
  Object.keys(STATES).filter((state) => GROUPS[group].includes(state.split("-")[0]));
/** `Saved` goes away after a moment. */
const isShort = (state) => state === "checks-saved";
const QUIET = ":disabled, [aria-busy], [data-away] *";

async function bring(view, states, partIn) {
  const { page } = view;
  await settled(view);
  for (const state of states) {
    await STATES[state].act?.(partIn(page, state));
    await pause(page);
  }
  await settled(view);
}
/** What reaches over the edge of its part, or is cut there without an ellipsis. */
const outOf = (page) =>
  page.locator("[data-piece]").evaluateAll((all) =>
    all.flatMap((piece) => {
      const { left, right } = piece.firstElementChild.getBoundingClientRect();
      return [...piece.querySelectorAll("*")]
        .filter((one) => {
          const box = one.getBoundingClientRect();
          return box.width > 0 && (box.left < left - 3 || box.right > right + 3);
        })
        .filter((one) => !one.parentElement.closest("[data-tip-cut], .where"))
        .map((one) => `${piece.dataset.piece}: ${one.className || one.nodeName}`);
    }),
  );

const CONFLICTS = ["pull-conflict", "preview-conflict"];
const TASK = {
  en: ["Start a task for it", "New tasks start only in the folders of this computer."],
  ko: ["충돌을 해결할 작업 시작", "새 작업은 이 컴퓨터의 폴더에서만 시작합니다."],
};

for (const [i, group] of Object.keys(GROUPS).entries())
  describe(`${group} there`, { concurrency: 4 }, () => {
    const states = statesOf(group);
    for (const [j, look] of ["canvas", "timeline"].entries())
      for (const [k, language] of ["en", "ko"].entries()) {
        const theme = (i + j + k) % 2 === 0 ? "light" : "dark";
        const options = { look, language, theme, width: 280, size: { width: 1300, height: 2400 } };

        test(`says what it says here, below its computer: ${look}, ${language}, ${theme}`, async () => {
          const here = {};
          await open(states, options, async (view, page) => {
            await bring(view, states, (_page, state) =>
              page.locator(`[data-piece="${state}"] > div`),
            );
            for (const state of states)
              here[state] = await linesOf(page.locator(`[data-piece="${state}"] > div`));
          });
          await open(states, { ...options, there: NAS }, async (view, page) => {
            await bring(view, states, part);
            for (const state of states) {
              if (isShort(state)) continue;
              const lines = await linesOf(part(page, state));
              if (here[state].length === 0) assert.deepEqual(lines, [], state);
              else {
                assert.equal(lines.filter((line) => line === "nas").length, 1, state);
                const rest = lines.filter((line) => line !== "nas");
                const [task, instead] = TASK[language];
                const same = here[state].map((line) =>
                  CONFLICTS.includes(state) && line === task ? instead : line,
                );
                assert.deepEqual(rest, same, state);
              }
            }
            // Nothing was asked of the host of the window, and all of it with the ID of the other one.
            for (const method of ["git.status", "git.branches", "branch.preview", "coderun.list"])
              for (const { to, params } of await askedOf(view, method)) {
                const id = params.project ?? params.workspace;
                if (states.includes(String(id).split("@")[0])) assert.equal(to, NAS.ref, method);
                assert.ok(!String(id).includes("@"), id);
              }
          });
        });

        test(`has room for a long name and stands still while it is away: ${look}, ${language}, ${theme}`, () =>
          open(states, { ...options, there: LONG }, async (view, page) => {
            const steady = states.filter((state) => !isShort(state));
            await bring(view, steady, (_page, state) => part(page, state, LONG));
            assert.deepEqual(await outOf(page), []);
            const how = { within: ".page-git", quiet: ":disabled, [aria-busy]" };
            assert.deepEqual(await measure(page, how), []);
            assert.deepEqual(await measureControls(page, { within: ".page-git" }), []);
            const names = page.locator(".where-name");
            const cut = await names.evaluateAll((all) =>
              all.every((one) => one.scrollWidth > one.clientWidth && one.clientWidth > 100),
            );
            assert.ok(cut, "the name ends with an ellipsis");

            const before = {};
            for (const state of steady) before[state] = await linesOf(part(page, state, LONG));
            await goesAway(view, LONG);
            await settled(view);
            const asked = (await view.log()).length;
            const line = AWAY[language](LONG);
            for (const state of steady) {
              const lines = await linesOf(part(page, state, LONG));
              if (before[state].length === 0) {
                assert.deepEqual(lines, [], state);
                continue;
              }
              assert.equal(lines.filter((one) => one === line).length, 1, `${state}: ${lines}`);
              // What was being read is not read now. All else stays.
              const kept = before[state].filter(
                (one) => !/^(Reading|git을|브랜치를 읽는)/.test(one),
              );
              assert.deepEqual(
                lines.filter((one) => one !== line),
                kept,
                state,
              );
              const filter = await part(page, state, LONG)
                .locator("> .git")
                .evaluate((one) => getComputedStyle(one).filter);
              assert.equal(filter, "grayscale(1)");
            }
            assert.deepEqual(await liveIn(view, ".git"), []);
            await pressAll(view, ".git");
            await settled(view);
            assert.equal((await view.log()).length, asked, "nothing is asked, whatever is pressed");
            assert.deepEqual(await outOf(page), []);
            assert.deepEqual(await measure(page, { within: ".page-git", quiet: QUIET }), []);
          }));
      }
  });

describe("a computer that is back", { concurrency: 4 }, () => {
  test("is asked again, and what was typed is still there", () =>
    open(["commit", "checks"], { there: NAS }, async (view, page) => {
      const message = part(page, "commit").getByRole("textbox");
      const command = part(page, "checks").getByRole("textbox");
      await message.fill("Cut the months");
      await command.fill("npm run check");
      await goesAway(view, NAS);
      await part(page, "checks").getByText(AWAY.en(NAS)).waitFor();
      assert.equal(await message.inputValue(), "Cut the months");
      assert.equal(await command.inputValue(), "npm run check");
      const asked = (await askedThere(view, "git.status")).length;
      await comesBack(view, NAS);
      await settled(view);
      assert.ok((await askedThere(view, "git.status")).length > asked);
      assert.equal(await page.getByText(AWAY.en(NAS)).count(), 0);
      assert.deepEqual(await askedOf(view, "app.checks"), []);
      await command.press("Enter");
      await part(page, "checks").getByText("Saved").waitFor();
      assert.deepEqual(await askedThere(view, "app.checks"), [
        { project: "checks", command: "npm run check" },
      ]);
      await message.press("Control+Enter");
      await part(page, "commit").locator(".git-made").waitFor();
      assert.equal((await askedThere(view, "git.commit")).length, 1);
    }));

  test("the focus waits in the part whose control had it", () =>
    open(["push", "branches"], { there: NAS }, async (view, page) => {
      await part(page, "push").getByRole("button").focus();
      await goesAway(view, NAS);
      const held = () => page.evaluate(() => document.activeElement?.ariaLabel);
      await page.waitForFunction(() => document.activeElement?.ariaLabel === "Push on nas");
      await comesBack(view, NAS);
      await settled(view);
      assert.equal(await held(), "Push on nas");
      await page.keyboard.press("Tab");
      assert.equal(await held(), "Push 2 commits to origin/main");
    }));
});
