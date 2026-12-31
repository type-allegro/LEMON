// A task that begins at a branch, and one that has its words already (docs/inside.md sections 8 and
// 9.1): what the window of a new task says and sends, the way back to the folder, and the name of the
// branch at the work that began there.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { TEXT_END } from "../keys.ts";
import { measure, measureControls } from "../measure.ts";
import { listTask } from "./table.ts";
import {
  askedFor,
  button,
  done,
  LIST,
  olderRun,
  PROJECT,
  refused,
  runsWith,
  windows,
  WORK,
} from "./window.mjs";

const inWindow = windows();
const BRANCH = "lemon/20260304-1418";
/** A name of 80 letters. */
const LONG = `lemon/${"20260304-1418-".repeat(6)}`.slice(0, 80);
const WORDS = "Bring lemon/csv-a together with main.\nBoth changed src/io/csv.mjs.";
const SAID = {
  en: { row: "Starts at", leave: "Use the folder as it is", run: `Started at ${BRANCH}` },
  ko: { row: "시작 브랜치", leave: "지금 폴더에서 시작", run: `시작 브랜치 ${BRANCH}` },
};
const STARTS = { "coderun.start": done({ id: "run-new" }) };

const field = (page) => page.getByRole("textbox", { name: "What should change?" });
const dialog = (page) => page.getByRole("dialog", { name: "New task" });
const row = (page, language = "en") =>
  page.locator(".start-task .ui-facts > div", { hasText: SAID[language].row });
const place = (page, name) => page.getByRole("radio", { name });
const open = async (view, more = {}) => {
  await view.pro("openDialog", { kind: "task", ...more });
  await view.page.locator(".start-task").waitFor();
};
/** What went to a method, without the name it goes under. */
const sent = async (view, method) =>
  (await askedFor(view, method)).map(({ change: _change, command: _command, ...rest }) => rest);
const heard = (page, text) =>
  page.locator("[aria-live]").filter({ hasText: text }).first().waitFor({ state: "attached" });

describe("a task that begins at a branch", { concurrency: 3 }, () => {
  test("says where it begins, takes a copy, and sends the branch", () =>
    inWindow({ answers: STARTS }, async (view, page) => {
      await open(view, { base: BRANCH });
      assert.equal(await row(page).locator("code").innerText(), BRANCH);
      assert.ok(await place(page, "A copy").isChecked());
      assert.ok(await place(page, "This folder").isDisabled());
      assert.equal(
        await place(page, "This folder").getAttribute("aria-description"),
        "In this folder, work can start only from the files as they are now",
      );
      await field(page).fill("Sort the list");
      await button(page, "Start").click();
      await dialog(page).waitFor({ state: "detached" });
      assert.deepEqual(await sent(view, "coderun.start"), [
        {
          ...{ workspace: PROJECT, task: "Sort the list", title: "Sort the list", base: BRANCH },
          agents: [{ tool: "claude-code" }],
        },
      ]);
      assert.deepEqual(await view.calls("session.start"), []);
    }));

  test("sends it for both agents too", () =>
    inWindow({ answers: STARTS }, async (view, page) => {
      await open(view, { base: BRANCH, agent: "both" });
      await field(page).fill("Sort the list");
      await page.keyboard.press("Control+Enter");
      const [{ base, agents }] = await sent(view, "coderun.start");
      assert.equal(base, BRANCH);
      assert.deepEqual(agents, [{ tool: "claude-code" }, { tool: "codex" }]);
    }));

  for (const language of ["en", "ko"])
    test(`says so in the language of the window: ${language}`, () =>
      inWindow({ language }, async (view, page) => {
        await open(view, { base: BRANCH });
        assert.deepEqual((await row(page, language).innerText()).split(/\s*\n\s*/), [
          SAID[language].row,
          BRANCH,
          SAID[language].leave,
        ]);
      }));

  test("goes back to the folder with the keys, and what was typed stays", () =>
    inWindow({ answers: { "session.start": done({ session: 9 }) } }, async (view, page) => {
      await open(view, { base: BRANCH });
      await field(page).fill("Sort the list");
      await button(page, SAID.en.leave).focus();
      await page.keyboard.press("Enter");
      await row(page).waitFor({ state: "detached" });
      await heard(page, "The task starts at the folder as it is");
      // The button that had the focus is gone.
      assert.equal(await page.evaluate(() => document.activeElement.localName), "textarea");
      assert.equal(await field(page).inputValue(), "Sort the list");
      await page.getByText("This folder", { exact: true }).click();
      await button(page, "Start").click();
      assert.deepEqual(await sent(view, "session.start"), [
        { workspace: PROJECT, tool: "claude-code", mode: "direct", prompt: "Sort the list" },
      ]);
      assert.deepEqual(await view.calls("coderun.start"), []);
    }));

  test("sends no branch after the way back", () =>
    inWindow({ answers: STARTS }, async (view, page) => {
      await open(view, { base: BRANCH });
      await button(page, SAID.en.leave).click();
      await field(page).fill("Sort the list");
      await button(page, "Start").click();
      const [params] = await sent(view, "coderun.start");
      assert.equal("base" in params, false);
    }));

  test("keeps the branch and the text when the host refuses it", () => {
    const why = "This repository has no branch lemon/20260304-1418.";
    return inWindow({ answers: { "coderun.start": refused(why) } }, async (view, page) => {
      await open(view, { base: BRANCH });
      await field(page).fill("Sort the list");
      await button(page, "Start").click();
      await dialog(page).getByRole("alert").filter({ hasText: why }).waitFor();
      assert.equal(await field(page).inputValue(), "Sort the list");
      assert.equal(await row(page).locator("code").innerText(), BRANCH);
    });
  });

  test("that no agent could begin gives its text back to the window of a new task", () => {
    /** The Run in a state that the host has before any agent is there. */
    const begun = (state, notice) => {
      const [run] = runsWith(LIST, {}).runs;
      const agents = run.agents.map((agent) => ({ ...agent, state: "queued", session: null }));
      return done({ runs: [{ ...run, id: "run-new", state, notice, agents }] });
    };
    const why = "Claude Code could not start: it is not signed in.";
    const notice = { code: "", args: {}, text: why };
    const answers = { ...STARTS, [olderRun("run-new")]: begun("queued", null) };
    return inWindow({ answers }, async (view, page) => {
      await open(view, { base: BRANCH, words: WORDS });
      await button(page, "Start").click();
      await dialog(page).waitFor({ state: "detached" });
      await view.answer(olderRun("run-new"), begun("cancelled", notice));
      await view.put({});
      await page.getByRole("region", { name: "Notice" }).getByText(why).waitFor();
      await open(view);
      assert.equal(await field(page).inputValue(), WORDS);
      assert.equal(await row(page).count(), 0);
    });
  });

  test("has the whole of a long name as a tip", () =>
    inWindow({ size: { width: 480, height: 640 } }, async (view, page) => {
      await open(view, { base: LONG });
      const name = row(page).locator(".start-task-base");
      assert.ok(await name.evaluate((one) => one.scrollWidth > one.clientWidth));
      await name.hover();
      assert.equal(await page.locator(".ui-tooltip").innerText(), LONG);
    }));
});

describe("a task that has its words", { concurrency: 3 }, () => {
  test("has them in its field, and sends what the person made of them", () =>
    inWindow({ answers: STARTS }, async (view, page) => {
      await open(view, { words: WORDS });
      assert.equal(await field(page).inputValue(), WORDS);
      assert.equal(await row(page).count(), 0);
      await field(page).press(TEXT_END);
      await page.keyboard.type(" Keep both.");
      await button(page, "Start").click();
      const [{ task }] = await sent(view, "coderun.start");
      assert.equal(task, `${WORDS} Keep both.`);
    }));

  test("leaves alone what was typed for another one", () =>
    inWindow({}, async (view, page) => {
      await open(view);
      await field(page).fill("Sort the list");
      await button(page, "Cancel").click();
      await open(view, { words: WORDS });
      assert.equal(await field(page).inputValue(), WORDS);
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      await open(view);
      assert.equal(await field(page).inputValue(), "Sort the list");
    }));
});

/** The work of the day, begun at a branch. */
const begunAt = (from) => ({
  "coderun.list": done(runsWith(LIST, ({ base }) => ({ base: { ...base, from } }))),
});
const work = async (view) => {
  await view.pro("selectTask", listTask());
  await view.page.locator(".start-talk li").first().waitFor();
};
const where = (page) => page.locator(".start-work-where");

describe("work that began at a branch", { concurrency: 3 }, () => {
  for (const language of ["en", "ko"])
    test(`names it: ${language}`, () =>
      inWindow({ address: WORK, language, answers: begunAt(BRANCH) }, async (view, page) => {
        await work(view);
        const said = (await where(page).nth(1).textContent()).replace(/\s+/g, " ").trim();
        assert.equal(said.replace(BRANCH, ` ${BRANCH}`).replace(/\s+/g, " "), SAID[language].run);
      }));

  test("says nothing of one when it began at the folder", () =>
    inWindow({ address: WORK }, async (view, page) => {
      await work(view);
      assert.equal(await where(page).count(), 1);
    }));

  test("has the whole of a long name as a tip", () =>
    inWindow({ address: WORK, answers: begunAt(LONG) }, async (view, page) => {
      await work(view);
      const name = where(page).nth(1).locator("code").locator("..");
      assert.ok(await name.evaluate((one) => one.scrollWidth > one.clientWidth));
      await name.hover();
      assert.equal(await page.locator(".ui-tooltip").innerText(), LONG);
    }));
});

describe("can be read, and nothing is cut", { concurrency: 4 }, () => {
  const SIZES = [
    { width: 1440, height: 900 },
    { width: 480, height: 640 },
    { width: 360, height: 900 },
  ];
  for (const [i, size] of SIZES.entries())
    for (const [k, language] of ["en", "ko"].entries()) {
      const look = { size, language, theme: (i + k) % 2 === 0 ? "light" : "dark" };
      const name = `${size.width} px, ${language}, ${look.theme}`;
      test(`the window of a new task: ${name}`, () =>
        inWindow(look, async (view, page) => {
          await open(view, { base: k === 0 ? LONG : BRANCH, words: WORDS });
          assert.deepEqual(await measure(page, { within: ".start-task" }), []);
          assert.deepEqual(await measureControls(page, { within: ".start-task" }), []);
        }));
      test(`the work: ${name}`, () =>
        inWindow({ address: WORK, ...look, answers: begunAt(LONG) }, async (view, page) => {
          await work(view);
          assert.deepEqual(await measure(page, { within: ".start-work" }), []);
        }));
    }
});
