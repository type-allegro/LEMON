// A new task and the folder of another project (docs/desktop.md sections 5.8 and 12.10).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { FOLDER } from "../git/places.ts";
import {
  answerOf,
  askedFor,
  button,
  done,
  olderRun,
  proOf,
  PROJECT,
  refused,
  until,
  WORK,
  windows,
} from "./window.mjs";

const inWindow = windows();
const field = (page) => page.getByRole("textbox", { name: "What should change?" });
const dialog = (page) => page.getByRole("dialog", { name: "New task" });
const open = async (page) => {
  await page.keyboard.press("Control+n");
  await field(page).waitFor();
};
const choose = async (page, now, next) => {
  await button(page, now).click();
  await page.getByRole("menuitem", { name: next }).click();
};
const agents = (change) => (sample) =>
  (sample.agents = sample.agents.map((agent) => ({ ...agent, ...change[agent.agent] })));
/** Work that begins: its conversation, that it started, and its instruction. */
const begin = async (view, run, session = 99) => {
  const [call, event] = await view.page.evaluate(
    ({ run, session, project }) => {
      const { sample } = window.harness;
      const at = sample.now;
      return [
        {
          ...{ id: "codex/new", project, origin: "app", run, agent: "codex", session },
          ...{ conversation: "new", title: "Sort by date", state: "working", called: at },
          ...{ ended: null, resume: null, reading: null },
          reach: { by: "lemon", send: "now", why: null, hold: null },
        },
        at,
      ];
    },
    { run, session, project: PROJECT },
  );
  const calls = await view.page.evaluate(() => window.harness.sample.state.calls);
  await view.put({ calls: [...calls, call] });
  const own = { at: event, until: event, call: call.id, actor: "codex", subagent: null };
  const more = { files: [], step: null, change: null };
  // The host tells of the conversation first. In a Run that belongs to the instruction already.
  await view.happen([
    {
      ...{ ...own, ...more, id: 990_000, kind: "session", text: { text: "Started", code: null } },
      prompt: run === null ? null : 990_001,
    },
  ]);
  const text = { text: "Sort the list by date", code: null };
  await view.happen([{ ...own, ...more, id: 990_001, kind: "prompt", text, prompt: null }]);
};

/** What the host has of a Run none of whose agents could begin (docs/desktop.md section 12.10). */
const cannotBegin = () => {
  const [run] = answerOf(WORK, "coderun.list").runs;
  const text =
    "Claude Code is not signed in. Run claude in a terminal and sign in, then start again.";
  const reason = { code: "session.refused.claudeSignedOut", args: {}, text };
  const notice = {
    ...{ code: "run.attempt.startFailed", args: { tool: "Claude Code", reason } },
    text: `Claude Code could not start: ${text}`,
  };
  const agents = run.agents.map((agent) => ({ ...agent, state: "failed", session: null }));
  return done({ runs: [{ ...run, id: "run-new", state: "cancelled", notice, agents }] });
};
/** The answer of a host that prepares a Run, until the test has another one. */
const waits = () => {
  const [run] = answerOf(WORK, "coderun.list").runs;
  const agents = run.agents.map((agent) => ({ ...agent, state: "queued", session: null }));
  return done({ runs: [{ ...run, id: "run-new", state: "queued", notice: null, agents }] });
};
const begins = { "coderun.start": done({ id: "run-new" }), [olderRun("run-new")]: waits() };
const line = (page) => page.getByRole("region", { name: "Notice" });

describe("a new task", { concurrency: 4 }, () => {
  test("starts in a copy, once, and is selected as soon as it is there", () =>
    inWindow({ answers: { "coderun.start": done({ id: "run-new" }) } }, async (view, page) => {
      await open(page);
      await choose(page, "Claude Code", "Codex");
      await field(page).fill("Sort the list by date");
      await button(page, "Start").dblclick();
      await dialog(page).waitFor({ state: "detached" });
      const calls = await view.calls("coderun.start");
      assert.equal(calls.length, 1);
      const { command, ...params } = calls[0];
      assert.equal(typeof command, "string");
      assert.deepEqual(params, {
        ...{ workspace: PROJECT, task: "Sort the list by date" },
        ...{ title: "Sort the list by date", agents: [{ tool: "codex" }] },
      });
      await begin(view, "run-new");
      await until(view, "selected", (one) => one?.key === "prompt:990001");
      assert.equal(await proOf(view, "side"), "properties");
      await open(page);
      assert.equal(await field(page).inputValue(), "");
    }));

  test("of one long line gets a title that the host takes", () =>
    inWindow({ answers: { "coderun.start": done({ id: "run-new" }) } }, async (view, page) => {
      const task = "Read dates such as 03/04/2026 too, with a test for each of them. "
        .repeat(6)
        .trim();
      await open(page);
      await field(page).fill(task);
      await button(page, "Start").click();
      await dialog(page).waitFor({ state: "detached" });
      const [sent] = await view.calls("coderun.start");
      assert.equal(sent.task, task);
      // It refuses one of more than 200 letters, whatever the task is.
      assert.equal(sent.title, task.slice(0, 200).trim());
    }));

  test("that no agent could begin says why, and what was typed is there again", () =>
    inWindow({ answers: begins }, async (view, page) => {
      await open(page);
      await field(page).fill("Sort the list by date");
      await button(page, "Start").click();
      await dialog(page).waitFor({ state: "detached" });
      // Somebody who went on to something else is told as well.
      await view.pro("selectTask", "step:csv");
      await view.answer(olderRun("run-new"), cannotBegin());
      await view.put({});
      await line(page)
        .getByText(/^Claude Code could not start: Claude Code is not signed in\. Run claude/)
        .waitFor();
      await open(page);
      assert.equal(await field(page).inputValue(), "Sort the list by date");
    }));

  test("that no agent could begin leaves alone what was typed since", () =>
    inWindow({ answers: begins }, async (view, page) => {
      await open(page);
      await field(page).fill("Sort the list by date");
      await button(page, "Start").click();
      await dialog(page).waitFor({ state: "detached" });
      await open(page);
      await field(page).fill("Print the sums");
      await view.answer(olderRun("run-new"), cannotBegin());
      await view.put({});
      // Beside an open window only what it holds has a role.
      await page.locator(".ui-notice", { hasText: "Claude Code could not start" }).waitFor();
      assert.equal(await field(page).inputValue(), "Print the sums");
    }));

  test("that no agent could begin gives back what was typed for each of two", () =>
    inWindow({ answers: begins }, async (view, page) => {
      const tasks = ["Sort the list by date", "Print the sums", "Sort the list by date"];
      for (const task of tasks) {
        await open(page);
        await field(page).fill(task);
        await button(page, "Start").click();
        await dialog(page).waitFor({ state: "detached" });
        // Two presses close together are one.
        await page.waitForTimeout(750);
      }
      await view.answer(olderRun("run-new"), cannotBegin());
      await view.put({});
      await line(page)
        .getByText(/^Claude Code could not start/)
        .waitFor();
      await open(page);
      assert.equal(await field(page).inputValue(), "Sort the list by date\n\nPrint the sums");
    }));

  test("is not asked after any more once it began", () =>
    inWindow({ answers: begins }, async (view, page) => {
      await open(page);
      await field(page).fill("Sort the list by date");
      await button(page, "Start").click();
      await dialog(page).waitFor({ state: "detached" });
      await begin(view, "run-new");
      await until(view, "selected", (one) => one?.key === "prompt:990001");
      await view.answer(olderRun("run-new"), cannotBegin());
      await view.put({});
      await view.page.waitForTimeout(300);
      assert.equal(await line(page).count(), 0);
    }));

  test("works in the folder with one agent", () =>
    inWindow({ answers: { "session.start": done({ session: 9 }) } }, async (view, page) => {
      await open(page);
      await page.getByText("This folder", { exact: true }).click();
      await page.getByText("The agent changes the files of this folder directly").waitFor();
      await field(page).fill("Sort the list");
      await page.keyboard.press("Control+Enter");
      const [{ change: _, ...params }] = await askedFor(view, "session.start");
      assert.deepEqual(params, {
        ...{ workspace: PROJECT, tool: "claude-code", mode: "direct", prompt: "Sort the list" },
      });
      assert.deepEqual(await view.calls("coderun.start"), []);
      // The conversation begins before its first instruction is there.
      await begin(view, null, 9);
      await until(view, "selected", (one) => one?.key === "prompt:990001");
      assert.equal(await proOf(view, "side"), "properties");
    }));

  test("shows how it stands also when it was begun beside the changes", () =>
    inWindow({ answers: { "session.start": done({ session: 9 }) } }, async (view, page) => {
      await page.getByRole("tab", { name: /^Changes/ }).click();
      await open(page);
      await page.getByText("This folder", { exact: true }).click();
      await field(page).fill("Sort the list");
      await page.keyboard.press("Control+Enter");
      await askedFor(view, "session.start");
      assert.equal(await proOf(view, "tab"), "changes");
      await begin(view, null, 9);
      await until(view, "tab", (tab) => tab === "map");
      await page
        .locator(".start-work")
        .getByRole("button", { name: "Stop", exact: true })
        .waitFor();
    }));

  test("gives both agents a copy each", () =>
    inWindow({ answers: { "coderun.start": done({ id: "run-new" }) } }, async (view, page) => {
      await open(page);
      await page.getByText("This folder", { exact: true }).click();
      await choose(page, "Claude Code", "Both");
      assert.ok(await page.getByRole("radio", { name: "This folder" }).isDisabled());
      assert.ok(await page.getByRole("radio", { name: "A copy" }).isChecked());
      await field(page).fill("Sort the list");
      await button(page, "Start").click();
      const [{ agents: started }] = await askedFor(view, "coderun.start");
      assert.deepEqual(started, [{ tool: "claude-code" }, { tool: "codex" }]);
    }));

  test("offers the repository where no copy can be made, and says why at the choice", () =>
    inWindow(
      { address: "pro:nogit", answers: { "git.look": { result: FOLDER } } },
      async (view, page) => {
        await open(page);
        // tests/ui/git/task.test.mjs has what the card does.
        await dialog(page).getByRole("button", { name: "Make a repository here" }).waitFor();
        const copy = page.getByRole("radio", { name: "A copy" });
        assert.ok(await copy.isDisabled());
        // The card stands in the place of the sentence, which is left to who hears the choice.
        const why = "A copy needs a git repository with a commit";
        assert.equal(await copy.getAttribute("aria-description"), why);
        assert.equal(await dialog(page).getByText(why).count(), 0);
        assert.ok(await page.getByRole("radio", { name: "This folder" }).isChecked());
        // Two agents always get copies: they wait for the repository, and the window says so.
        await choose(page, "Claude Code", /^Both/);
        await dialog(page).getByText(why).waitFor();
        assert.ok(await button(page, "Start").isDisabled());
        await choose(page, "Both, a copy each", /^Claude Code/);
        await field(page).fill("Sort the list");
        await button(page, "Start").click();
        assert.equal((await askedFor(view, "session.start")).length, 1);
        assert.deepEqual(await view.calls("coderun.start"), []);
      },
    ));

  test("has an agent off that cannot start, with the reason", () =>
    inWindow(
      { change: agents({ codex: { version: null }, "claude-code": { connected: "yes" } }) },
      async (view, page) => {
        await open(page);
        await button(page, "Claude Code").click();
        const codex = page.getByRole("menuitem", { name: /^Codex.* not on this computer$/ });
        assert.equal(await codex.getAttribute("aria-disabled"), "true");
        const both = page.getByRole("menuitem", { name: /^Both.* Codex: not on this computer$/ });
        assert.equal(await both.getAttribute("aria-disabled"), "true");
      },
    ));

  test("keeps what was typed when it is closed, and puts the file into it", () =>
    inWindow({}, async (view, page) => {
      await open(page);
      await page.keyboard.type("Sort the list");
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      await open(page);
      assert.equal(await field(page).inputValue(), "Sort the list");
      await page.keyboard.type(" by date");
      assert.equal(await field(page).inputValue(), "Sort the list by date");
      await field(page).fill("");
      await page.keyboard.press("Escape");
      await view.pro("openDialog", { kind: "task", file: "src/io/store.mjs" });
      await field(page).waitFor();
      await page.keyboard.type("read it once");
      assert.equal(await field(page).inputValue(), "src/io/store.mjs: read it once");
    }));

  test("shows a refusal in the words of the host and keeps the text", () =>
    inWindow({ answers: { "coderun.start": refused("The disk is full.") } }, async (view, page) => {
      await open(page);
      await field(page).fill("Sort the list");
      await button(page, "Start").click();
      await page.getByRole("alert").filter({ hasText: "The disk is full." }).waitFor();
      assert.equal(await field(page).inputValue(), "Sort the list");
      assert.ok(await button(page, "Start").isEnabled());
    }));

  test("cannot start while the host is away", () =>
    inWindow({}, async (view, page) => {
      await open(page);
      await field(page).fill("Sort the list");
      await view.send({ type: "host", host: { state: "stopped", version: "1.0.0" } });
      await page.waitForFunction(
        () => document.querySelector(".start-task footer button:last-of-type").disabled,
      );
      await page.keyboard.press("Control+Enter");
      assert.deepEqual(await view.calls("coderun.start"), []);
      assert.equal(await field(page).inputValue(), "Sort the list");
    }));
});

describe("another folder", { concurrency: 4 }, () => {
  const NOTES = "w-notes-api";
  const shown = (page) =>
    page.evaluate(async () => (await window.harness.app.view()).useView.getState().project);
  const open = async (view, page) => {
    await page.keyboard.press("Control+o");
    await page.waitForFunction(() =>
      window.harness.log.some((one) => one.kind === "act" && one.action.do === "folder"),
    );
    assert.equal((await view.acts("folder")).length, 1);
  };

  test("is on screen when it was chosen", () =>
    inWindow({ answers: { folder: done(NOTES) } }, async (view, page) => {
      assert.equal(await shown(page), PROJECT);
      await open(view, page);
      for (const end = Date.now() + 3_000; (await shown(page)) !== NOTES;)
        assert.ok(Date.now() < end, "the project did not change");
    }));

  test("changes nothing when none was chosen", () =>
    inWindow({ answers: { folder: done(null) } }, async (view, page) => {
      await open(view, page);
      assert.equal(await shown(page), PROJECT);
    }));

  test("is asked for once while the window for it is there", () =>
    inWindow({ answers: { folder: { never: true } } }, async (view, page) => {
      await open(view, page);
      await page.keyboard.press("Control+o");
      assert.equal((await view.acts("folder")).length, 1);
    }));

  test("is not asked for in an empty window, where a call brings the first project", () =>
    inWindow({ address: "pro:first", asks: [] }, async (view, page) => {
      assert.equal(await shown(page), null);
      await page.keyboard.press("Control+o");
      await page.keyboard.press("Control+n");
      await page.keyboard.press("Control+k");
      await page.getByRole("combobox").fill("e");
      await page.getByRole("option").first().waitFor();
      const names = await page.getByRole("option").allInnerTexts();
      assert.ok(!names.some((name) => /folder|task/i.test(name)), names.join(", "));
      assert.deepEqual(await view.acts("folder"), []);
      assert.equal(await field(page).count(), 0);
    }));

  test("is said when it is refused", () =>
    inWindow({ answers: { folder: refused("This is not a folder.") } }, async (view, page) => {
      await open(view, page);
      await page.getByText("This is not a folder.").first().waitFor();
      assert.equal(await shown(page), PROJECT);
    }));
});
