// Work that was started in the app, at the right (docs/desktop.md sections 12.10 and 14.7).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { pages } from "../timeline/window.mjs";
import { listTask } from "./table.ts";
import {
  agentWith,
  answerOf,
  askedFor,
  button,
  callsAgain,
  checkedAgain,
  CSV,
  done,
  LIST,
  olderRun,
  PROJECT,
  proOf,
  refused,
  runsWith,
  windows,
  WORK,
} from "./window.mjs";

const inWindow = windows();
const field = (page) => page.getByRole("textbox", { name: "Message to Claude Code" });
const messages = (page) => page.getByRole("list", { name: "Messages" }).getByRole("listitem");
const state = (page) => page.locator(".start-state");

/** The panel of the work, its Run changed. */
const shown = (change, options, run) =>
  inWindow(
    {
      address: WORK,
      ...options,
      answers: { "coderun.list": done(runsWith(LIST, change)), ...options?.answers },
    },
    async (view, page) => {
      await view.pro("selectTask", listTask());
      await messages(page).first().waitFor();
      await run(view, page);
    },
  );

/** A message of the person as the host recorded it. One that has no conversation did not arrive. */
async function written(page, text, calls, more = {}) {
  const now = await page.evaluate(() => window.harness.sample.now);
  const prompt = Number(listTask().split(":")[1]);
  const { events } = answerOf(WORK, "app.events", { project: PROJECT });
  const { call } = events.find(({ id }) => id === prompt);
  return {
    ...{ id: 990_002, at: now, until: now, call, actor: "claude-code", subagent: null },
    ...{ kind: "prompt", text: { text, code: null }, files: [], step: null, change: null },
    ...{ prompt, calls: calls ?? [call] },
    ...(calls ? { stopped: now } : {}),
    ...more,
  };
}
const missed = "Claude Code did not get this message";
const recorded = () => answerOf(WORK, "app.events", { project: PROJECT }).events;
const ofWork = ({ prompt }) => `prompt:${prompt}` === listTask();
/** What was recorded of the work, as if its agent had been at a step of the plan. */
const atStep = (kind) =>
  recorded()
    .filter((one) => one.kind === kind && ofWork(one))
    .map((one) => ({ ...one, step: "readme" }));
/** The same work in the folder of the project, its turn over. */
const inFolder = ({ state: now }) => {
  Object.assign(
    now.calls.find(({ run }) => run === LIST),
    { run: null, state: "idle" },
  );
};

describe("the messages", { concurrency: 4 }, () => {
  test("have what the agent said at a step of the plan too", () =>
    shown({}, {}, async (view, page) => {
      const before = await messages(page).allInnerTexts();
      assert.ok(before.length > 2);
      await view.happen(atStep("message"));
      await view.happen([
        await written(page, "And the sums at the right.", undefined, { step: "readme" }),
      ]);
      await messages(page).filter({ hasText: "And the sums at the right." }).waitFor();
      assert.deepEqual((await messages(page).allInnerTexts()).slice(0, -1), before);
    }));
  test("are there from the first one when the work began on an earlier day", () => {
    const day = 24 * 60 * 60_000;
    const early = ({ at, until, ...one }) => ({
      ...one,
      at: at - day,
      until: until && until - day,
    });
    const events = recorded();
    const older = events.filter((one) => ofWork(one) || `prompt:${one.id}` === listTask());
    const today = older.splice(-1);
    // The page that comes first ends after them, on the same earlier day.
    const last = early({ ...events.at(-1), id: 990_020 });
    const newest = [last, ...events.filter((one) => !older.includes(one))];
    const answers = pages(PROJECT, newest, older.map(early));
    const change = ({ state: now }) => {
      now.calls.find(({ run }) => run === LIST).called -= day;
    };
    return shown({}, { answers, change }, async (view, page) => {
      await messages(page).nth(2).waitFor();
      const texts = await messages(page).allInnerTexts();
      assert.match(texts[0], /Dec 24 14:30\s+Group expense list by month\.$/);
      assert.ok(texts.at(-1).includes(today[0].text.text.slice(0, 20)));
    });
  });
  test("are those of the person and the agent with their times", () =>
    shown({}, {}, async (view, page) => {
      const texts = (await messages(page).allInnerTexts()).map((one) =>
        one.replaceAll(/\s+/g, " "),
      );
      assert.equal(texts.length, 3);
      assert.match(texts[0], /^You 14:30 Group expense list by month\.$/);
      assert.match(texts[1], /^Claude Code 14:32 /);
      assert.equal(await messages(page).first().locator("code").innerText(), "expense list");
      // The first message is the task as it was written, so its name above needs no more than two lines.
      assert.equal(await page.locator(".start-work > .ui-subject[data-brief]").count(), 1);
      assert.equal(await state(page).count(), 0);
    }));

  test("show the next one at once, marked until the host has it, and send it once", () =>
    shown({}, { answers: { "session.send": { never: true } } }, async (view, page) => {
      await field(page).fill("Newest month `first`");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      const last = messages(page).last();
      await last.getByText("Sending…").waitFor();
      assert.equal(await field(page).inputValue(), "");
      assert.equal((await view.calls("session.send")).length, 1);
      const { text, session } = (await view.calls("session.send"))[0];
      assert.deepEqual({ text, session }, { text: "Newest month `first`", session: 1 });
      const now = await page.evaluate(() => window.harness.sample.now);
      const call = await page.evaluate(
        () => window.harness.sample.state.calls.find(({ run }) => run === "run-list").id,
      );
      await view.happen([
        {
          ...{ id: 990_002, at: now, until: now, call, actor: "claude-code", subagent: null },
          ...{ kind: "prompt", text: { text: "Newest month `first`", code: null }, files: [] },
          ...{ prompt: Number(listTask().split(":")[1]), step: null, change: null },
        },
      ]);
      await last.locator("time").waitFor();
      assert.equal(await page.getByText("Sending…").count(), 0);
      assert.equal(await messages(page).count(), 4);
    }));

  test("go back into the field when the host refuses, with its reason", () =>
    shown({}, { answers: { "session.send": refused("It is stopping.") } }, async (view, page) => {
      await field(page).fill("Newest first");
      await page.keyboard.press("Enter");
      await page.getByRole("alert").filter({ hasText: "It is stopping." }).waitFor();
      assert.equal(await field(page).inputValue(), "Newest first");
      assert.equal(await messages(page).count(), 3);
    }));

  /** The event of a message to the work: `calls` are the conversations that work at it. */

  test("say that the agent never got one, which stands in the field again once", () =>
    shown({}, { answers: { "session.send": done() } }, async (view, page) => {
      const text = "Newest month `first`";
      await field(page).fill(text);
      await page.keyboard.press("Enter");
      await askedFor(view, "session.send");
      await view.happen([await written(page, text)]);
      const last = messages(page).last();
      await last.locator("time").waitFor();
      assert.equal(await page.getByText(missed).count(), 0);
      assert.equal(await field(page).inputValue(), "");
      await field(page).fill("Then the sums");
      // Its program ended before it had read the message.
      await view.happen([await written(page, text, [])]);
      await last.getByText(missed, { exact: true }).waitFor();
      assert.equal(await messages(page).count(), 4);
      assert.equal(await field(page).inputValue(), `${text}\nThen the sums`);
      await field(page).fill("");
      await view.happen([await written(page, text, [], { step: null })]);
      await page.waitForTimeout(200);
      assert.equal(await field(page).inputValue(), "", "it came back once");
    }));

  test("stand in the field again when the agent began anew for them, in a conversation with another name", () =>
    shown({}, { answers: { "session.send": done() } }, async (view, page) => {
      await field(page).fill("Newest first");
      await page.keyboard.press("Enter");
      await askedFor(view, "session.send");
      const { calls } = await page.evaluate(() => window.harness.sample.state);
      const before = calls.find(({ run }) => run === LIST);
      const id = "claude-code/anew";
      await view.put({ calls: calls.map((one) => (one === before ? { ...one, id } : one)) });
      await view.happen([await written(page, "Newest first", [], { call: id })]);
      await messages(page).last().getByText(missed).waitFor();
      assert.equal(await page.getByText("Sending…").count(), 0);
      assert.equal(await field(page).inputValue(), "Newest first");
    }));

  test("stand in the field once when the record tells first that the agent did not get it", () =>
    shown({}, {}, async (view, page) => {
      await page.evaluate(() => {
        const { call } = window.lemonade;
        window.lemonade.call = (method, params) =>
          method === "session.send"
            ? new Promise((answer) => (window.answerSend = answer))
            : call(method, params);
      });
      await field(page).fill("Newest first");
      await page.keyboard.press("Enter");
      await messages(page).last().getByText("Sending…").waitFor();
      await view.happen([await written(page, "Newest first", [])]);
      await messages(page).last().getByText(missed).waitFor();
      await page.evaluate(() =>
        window.answerSend({
          ok: false,
          error: { kind: "refused", message: "Claude Code did not take it.", code: null },
        }),
      );
      await page.getByRole("alert").filter({ hasText: "did not take it" }).waitFor();
      assert.equal(await field(page).inputValue(), "Newest first");
      assert.equal(await messages(page).count(), 4);
    }));

  test("stand in the field for as long as the agent has not confirmed them", async (t) => {
    const unsure = "Claude Code did not confirm this message, so it may or may not have it";
    /** LEMON has stopped waiting: the host refuses the message, and then `event` tells of it. */
    const inDoubt = (run, isTold = true) =>
      shown({}, {}, async (view, page) => {
        await page.evaluate(() => {
          const { call } = window.lemonade;
          window.lemonade.call = (method, params) =>
            method === "session.send"
              ? new Promise((answer) => (window.answerSend = answer))
              : call(method, params);
        });
        await field(page).fill("Newest first");
        await page.keyboard.press("Enter");
        await messages(page).last().getByText("Sending…").waitFor();
        const own = await written(page, "Newest first");
        await view.happen([own]);
        await messages(page).last().locator("time").waitFor();
        await page.evaluate(() => {
          const code = "session.refused.unanswered";
          window.answerSend({ ok: false, error: { kind: "refused", message: "Not sure.", code } });
        });
        if (isTold) {
          await view.happen([{ ...own, unsure: "turn" }]);
          await messages(page).last().getByText(unsure, { exact: true }).waitFor();
          assert.equal(await field(page).inputValue(), "Newest first");
        }
        await run(view, page, own);
        // The message itself says how it stands.
        assert.equal(await page.getByRole("alert").count(), 0);
        assert.equal(await page.getByText(unsure).count(), 0);
        assert.equal(await messages(page).count(), 4);
      });
    const isIn = (page, words) =>
      page.waitForFunction(
        (words) => document.querySelector(".start-tell textarea").value === words,
        words,
      );
    await t.test("they leave it when it does", () =>
      inDoubt(async (view, page, own) => {
        // It stands there once, however often it is told.
        await view.happen([{ ...own, unsure: "turn", stopped: own.at }]);
        await page.waitForTimeout(200);
        await isIn(page, "Newest first");
        await view.happen([own]);
        await isIn(page, "");
      }),
    );
    await t.test("without what was written behind them", () =>
      inDoubt(async (view, page, own) => {
        await field(page).fill("Newest first\nThen the sums");
        await view.happen([own]);
        await isIn(page, "Then the sums");
      }),
    );
    await t.test("but not when they were changed there", () =>
      inDoubt(async (view, page, own) => {
        await field(page).fill("Oldest first");
        await view.happen([own]);
        await page.waitForTimeout(200);
        await isIn(page, "Oldest first");
      }),
    );
    await t.test("they stay once when it never got them", () =>
      inDoubt(async (view, page, own) => {
        await view.happen([{ ...own, calls: [], stopped: own.at }]);
        await messages(page).last().getByText(missed, { exact: true }).waitFor();
        await isIn(page, "Newest first");
      }),
    );
    await t.test("they do not come when the doubt was over before it was told", () =>
      inDoubt(async (view, page, own) => {
        await view.happen([own]);
        await page.waitForTimeout(200);
        await isIn(page, "");
      }, false),
    );
  });

  test("are those of the whole conversation in the folder, whose messages have tracks of their own", () =>
    shown(
      {},
      {
        change: ({ state: now }) =>
          Object.assign(
            now.calls.find(({ run }) => run === LIST),
            { run: null, state: "working" },
          ),
        answers: { "session.send": done() },
      },
      async (view, page) => {
        await field(page).fill("Newest first");
        await page.keyboard.press("Enter");
        await askedFor(view, "session.send");
        const own = await written(page, "Newest first", undefined, { prompt: 990_002 });
        delete own.calls;
        await view.happen([own]);
        const [mine, answer] = [messages(page).nth(3), messages(page).nth(4)];
        await mine.locator("time").waitFor();
        assert.equal(await page.getByText("Sending…").count(), 0);
        await view.happen([
          {
            ...{ ...own, id: 990_005, kind: "message" },
            text: { text: "Sorted by month, the newest first.", code: null },
          },
        ]);
        await answer.getByText("Sorted by month, the newest first.").waitFor();
        // From the track of the message as well.
        await view.pro("selectTask", "prompt:990002");
        await answer.getByText("Sorted by month, the newest first.").waitFor();
        assert.equal(await messages(page).count(), 5);
      },
    ));

  test("stay in the field when another conversation goes on for the agent", () =>
    shown(
      agentWith("a", { state: "failed" }),
      { answers: { "session.send": refused("Claude Code did not take the message.") } },
      async (view, page) => {
        await field(page).fill("Newest first");
        await page.keyboard.press("Enter");
        await page.getByRole("alert").filter({ hasText: "did not take" }).waitFor();
        // The agent begins again: its new conversation has a message of its own.
        const { calls } = await page.evaluate(() => window.harness.sample.state);
        const before = calls.find(({ run }) => run === LIST);
        const again = { ...before, id: "claude-code/again", session: 77, state: "working" };
        const now = agentWith("a", { state: "running", session: 77 });
        await view.answer("coderun.list", done(runsWith(LIST, now)));
        await view.put({ calls: [again, ...calls] });
        await view.happen([
          {
            ...{ id: 990_003, at: 2, until: 2, call: again.id, actor: "claude-code" },
            ...{ kind: "message", text: { text: "I begin again.", code: null }, files: [] },
            ...{ prompt: Number(listTask().split(":")[1]), step: null, change: null },
            subagent: null,
          },
        ]);
        await messages(page).getByText("I begin again.").waitFor();
        assert.equal(await page.getByRole("alert").count(), 0, "it was said of the one before");
        assert.equal(await field(page).inputValue(), "Newest first");
        assert.ok(await field(page).evaluate((one) => one === document.activeElement));
        // Two presses within 700 ms count as one.
        await page.waitForTimeout(750);
        await page.keyboard.press("Enter");
        const sent = (await askedFor(view, "session.send", 2)).map(({ session }) => session);
        assert.deepEqual(sent, [before.session, 77]);
      },
    ));

  test("cannot be sent while the host is away, and stay", () =>
    shown({}, {}, async (view, page) => {
      await view.send({ type: "host", host: { state: "stopped", version: "1.0.0" } });
      await page.waitForFunction(() => document.querySelector(".start-tell textarea").disabled);
      assert.equal(await messages(page).count(), 3);
      assert.ok(await button(page, "Stop").isDisabled());
      assert.ok(await button(page, "Show changes").isEnabled());
    }));
});

describe("the whole of a message", { concurrency: 4 }, () => {
  /** The talk with a message of several lines and a long one. Its texts come when `come` is called. */
  const inTalk = (run, options = {}) =>
    inWindow({ address: "pro:talk", ...options }, async (view, page) => {
      await page.evaluate(() => {
        const host = window.madeHost;
        const wait = new Promise((come) => (window.textsCome = come));
        window.madeHost = async (method, params) => {
          if (method === "app.words") await wait;
          return host(method, params);
        };
      });
      await view.pro("selectTask", listTask());
      await messages(page).nth(5).waitFor();
      await run(view, page, () => page.evaluate(() => window.textsCome()));
    });
  const talk = (page) => page.getByRole("list", { name: "Messages" });
  const several = (page) => messages(page).nth(3).locator("p");
  const isThere = (page) => messages(page).last().getByText("The end of it.").waitFor();

  test("has every line, with the marks of an agent's words", () =>
    inTalk(async (view, page, come) => {
      // Until the host has answered, the line of the event stands.
      assert.equal(await several(page).innerText(), "The list has one part for each month now.");
      await come();
      await isThere(page);
      assert.deepEqual((await several(page).innerText()).split("\n"), [
        "The list has one part for each month now.",
        "",
        "- Newest month first, with its sum",
        "- A month without an expense is left out",
        "",
        "expense list --month 2026-2 shows a single month as before.",
      ]);
      assert.equal(await several(page).locator("strong").innerText(), "Newest month first");
      assert.equal(await several(page).locator("code").innerText(), "expense list --month 2026-2");
      const long = (await messages(page).last().locator("p").innerText()).split("\n");
      assert.deepEqual([long.length, long.at(-1)], [28, "The end of it."]);
      // Each is asked for once, whatever else is drawn.
      await view.pro("selectNothing");
      await view.pro("selectTask", listTask());
      await isThere(page);
      const asked = (await view.calls("app.words")).flatMap(({ events }) => events);
      assert.deepEqual([asked.length, new Set(asked).size], [6, 6]);
    }));

  test("comes at the end of the list, which stays at its end", () =>
    inTalk(async (_view, page, come) => {
      await come();
      await isThere(page);
      const left = await talk(page).evaluate(
        ({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight,
      );
      assert.ok(Math.abs(left) < 2, String(left));
    }));

  test("stays at its end when a line comes under it and when its place gets smaller", () =>
    inTalk(async (view, page, come) => {
      await come();
      await isThere(page);
      const left = () =>
        talk(page).evaluate(
          ({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight,
        );
      const isAtEnd = async (when) => {
        await page.waitForTimeout(100);
        const now = await left();
        assert.ok(Math.abs(now) < 2, `${when}: ${now}`);
      };
      await view.happen([await written(page, "Newest first")]);
      await messages(page).last().getByText("Newest first").waitFor();
      await isAtEnd("the message came");
      await view.happen([await written(page, "Newest first", [])]);
      await messages(page).last().getByText(missed).waitFor();
      await isAtEnd("the agent did not get it");
      await page.addStyleTag({ content: ".start-work > .ui-subject { padding-bottom: 60px }" });
      await isAtEnd("more stands above it");
    }));

  test("does not move what somebody reads further up", () =>
    inTalk(async (_view, page, come) => {
      // The last message is as long as its text will be, so that there is something to scroll to.
      await page.addStyleTag({ content: ".start-talk > li:last-child { min-height: 900px }" });
      const read = messages(page).nth(4);
      const place = () => read.evaluate((one) => one.getBoundingClientRect().top);
      await read.evaluate((one) => {
        const list = one.closest(".start-talk");
        list.scrollTop += one.getBoundingClientRect().top - list.getBoundingClientRect().top;
      });
      await page.waitForTimeout(100);
      const before = await place();
      await come();
      await isThere(page);
      // The message above it has five lines more.
      assert.ok((await several(page).boundingBox()).height > 90);
      assert.ok(Math.abs((await place()) - before) < 1, `${before} ${await place()}`);
    }));

  test("is the line of the event when the host has no answer", () =>
    inTalk(
      async (_view, page) => {
        await page.waitForTimeout(200);
        assert.equal(await several(page).innerText(), "The list has one part for each month now.");
      },
      { answers: { "app.words": refused("There is no such thing.") } },
    ));
});

describe("how it stands", { concurrency: 4 }, () => {
  test("shows the changes in the copy", () =>
    shown({}, {}, async (view, page) => {
      await button(page, "Show changes").click();
      assert.equal(await proOf(view, "tab"), "changes");
      const selected = await proOf(view, "selected");
      assert.deepEqual([selected.run, selected.letter], [LIST, "a"]);
    }));

  test("says nothing that its Run has to tell before that is known, and takes nothing", () => {
    const { runs } = runsWith(LIST, {});
    const newest = done({ runs: runs.filter(({ id }) => id !== LIST) });
    const answers = { "coderun.list": newest, [olderRun(LIST)]: { never: true } };
    return shown({}, { answers }, async (view, page) => {
      await askedFor(view, "coderun.list", 2);
      await page.waitForTimeout(100);
      assert.ok(await button(page, "Stop").isDisabled());
      assert.ok(await button(page, "Show changes").isDisabled());
      // It is not in the folder of the project, and nobody knows whether it goes on.
      assert.equal((await page.locator(".start-work-where").innerText()).trim(), "Claude Code");
      assert.equal(await page.locator(".start-work [role=status]").count(), 0);
      // What is typed belongs to the agent, whose letter the Run tells.
      assert.equal(await field(page).count(), 0);
    });
  });

  test("shows the changes that were made in the folder at a step of the plan", () =>
    shown({}, { change: inFolder }, async (view, page) => {
      await button(page, "Show changes").click();
      assert.equal((await proOf(view, "selected")).key, listTask());
      await view.pro("chooseTab", "map");
      await view.happen(atStep("edit"));
      await button(page, "Show changes").click();
      assert.equal((await proOf(view, "selected")).key, "step:readme");
    }));

  test("asks before a copy goes also when no change in it is known", () => {
    // A command can have written a file a moment ago, and an edit can be of a day that was not read.
    const events = recorded().filter(({ kind }) => kind !== "edit");
    const answers = {
      "coderun.cancel": done(),
      "app.events": done({ seq: 1, more: false, events }),
    };
    return shown({}, { answers }, async (view, page) => {
      await button(page, "Stop").click();
      await page.getByText("The changes in the copy list-by-month are deleted.").waitFor();
      assert.deepEqual(await view.calls("coderun.cancel"), []);
    });
  });

  test("is that of the clip which was chosen, at a step that others worked on too", () =>
    shown(
      {},
      {
        change: ({ state: now }) => {
          const own = now.calls.find(({ run }) => run === LIST);
          const there = { ...own, run: null, state: "idle", ended: null };
          const codex = { ...there, agent: "codex" };
          now.calls.push(
            { ...codex, id: "codex/here", conversation: "here", session: 2 },
            { ...codex, id: "codex/called", conversation: "called", session: 3, origin: "called" },
            { ...there, id: "claude-code/there", conversation: "there", session: 4 },
          );
        },
      },
      async (view, page) => {
        const [edit] = atStep("edit");
        const by = (call, id) => ({ ...edit, call, actor: call.split("/")[0], id, prompt: id });
        const others = ["codex/here", "codex/called", "claude-code/there"];
        await view.happen([edit, ...others.map((call, n) => by(call, 990_031 + n))]);
        const where = page.locator(".start-work-where");
        const says = (text) => where.filter({ hasText: text }).waitFor();
        await view.pro("selectEvent", edit.id);
        await says("list-by-month");
        await view.pro("selectEvent", 990_031);
        await says("Codex");
        assert.ok(!(await where.innerText()).includes("list-by-month"));
        // The other one in the folder can be chosen above the messages, until a clip is chosen again.
        await page.locator(".start-work .ui-segment", { hasText: "Claude Code" }).click();
        await says("Claude Code");
        await view.pro("selectEvent", 990_031);
        await says("Codex");
        await button(page, "Show changes").click();
        assert.equal((await proOf(view, "selected")).key, "step:readme");
        await view.pro("chooseTab", "map");
        // With the step itself the work in a copy comes first.
        await says("list-by-month");
        // One that was called takes its messages in its own terminal.
        await view.pro("selectEvent", 990_032);
        await where.waitFor({ state: "detached" });
      },
    ));

  test("stays the one on screen when other work begins at the step", () => {
    const other = CSV.run;
    // Without it the newest would be shown.
    const change = ({ state: now }) =>
      now.calls.sort((a, b) => Number(b.run === other) - Number(a.run === other));
    const answers = { "coderun.cancel": done() };
    return shown({}, { answers, change }, async (view, page) => {
      const [edit] = atStep("edit");
      await view.happen([edit]);
      await view.pro("selectTask", "step:readme");
      const question = page.getByText("The changes in the copy list-by-month are deleted.");
      await button(page, "Stop").click();
      await question.waitFor();
      const { calls } = await page.evaluate(() => window.harness.sample.state);
      const { id: call, agent: actor } = calls.find(({ run }) => run === other);
      await view.happen([{ ...edit, call, actor, id: 990_040, prompt: 990_040 }]);
      await page.waitForTimeout(200);
      assert.equal(await question.count(), 1);
      await page.getByRole("dialog").getByRole("button", { name: "Stop", exact: true }).click();
      const [{ run }] = await askedFor(view, "coderun.cancel");
      assert.equal(run, LIST);
      // Chosen anew it is the other one.
      await view.pro("selectNothing");
      await view.pro("selectTask", "step:readme");
      await page.locator(".start-work .ui-segmented").waitFor();
    });
  });

  test("leaves the changes of a called conversation on screen when it begins at their step", () => {
    const change = ({ state: now }) => {
      const own = now.calls.find(({ run }) => run === LIST);
      const called = { ...own, id: "codex/called", conversation: "called", agent: "codex" };
      now.calls.push({ ...called, run: null, session: 3, origin: "called" });
    };
    return shown({}, { change }, async (view, page) => {
      const [edit] = atStep("edit");
      const by = { call: "codex/called", actor: "codex", id: 990_041, prompt: 990_041 };
      await view.happen([{ ...edit, ...by }]);
      const where = page.locator(".start-work-where");
      await view.pro("selectTask", "step:readme");
      await where.waitFor({ state: "detached" });
      await view.happen([edit]);
      await page.waitForTimeout(200);
      assert.equal(await where.count(), 0);
      // Chosen anew it is the work, which takes messages here.
      await view.pro("selectTask", "step:readme");
      await where.filter({ hasText: "list-by-month" }).waitFor();
      // A clip can be there before its conversation is.
      const next = "claude-code/next";
      await view.happen([{ ...edit, call: next, id: 990_042, prompt: 990_042 }]);
      await view.pro("selectEvent", 990_042);
      await where.waitFor({ state: "detached" });
      const { calls } = await page.evaluate(() => window.harness.sample.state);
      const own = calls.find(({ run }) => run === LIST);
      const known = { ...own, id: next, conversation: "next", run: null, session: 5 };
      await view.put({ calls: [...calls, known] });
      await where.filter({ hasText: "in this folder" }).waitFor();
    });
  });

  test("stays with an agent that goes on in a new conversation", () => {
    const again = 77;
    const list = (session) =>
      done(runsWith(CSV.run, (run) => agentWith("b", { ...(session && { session }) })(run)));
    return inWindow(
      { address: WORK, answers: { "coderun.list": list(null) } },
      async (view, page) => {
        const now = await page.evaluate(() => window.harness.sample.state);
        const own = now.calls.find((one) => one.run === CSV.run && one.agent === "claude-code");
        const { step } = recorded().find(({ call, step }) => call === own.id && step);
        await view.pro("selectTask", `step:${step}`);
        const where = page.locator(".start-work-where");
        await where.filter({ hasText: "Codex" }).waitFor();
        await page.locator(".start-work .ui-segment", { hasText: "Claude Code" }).click();
        await where.filter({ hasText: "Claude Code" }).waitFor();
        const asked = (await view.calls("coderun.list")).length;
        await view.answer("coderun.list", list(again));
        const next = { ...own, id: "claude-code/again", conversation: "again", session: again };
        await view.put({ ...now, runs: now.runs + 1, calls: [next, ...now.calls] });
        await askedFor(view, "coderun.list", asked + 1);
        await page.waitForTimeout(200);
        assert.match(await where.innerText(), /Claude Code/);
        // So does a clip of the conversation before it, though Codex stands first.
        const earlier = recorded().findLast(({ call }) => call === own.id);
        await view.pro("selectEvent", earlier.id);
        await page.waitForTimeout(200);
        assert.match(await where.innerText(), /Claude Code/);
      },
    );
  });

  test("keeps what is typed for an agent at every step it worked on", () =>
    shown({}, {}, async (view, page) => {
      await view.happen(atStep("edit"));
      await field(page).fill("And the sums");
      const old = await field(page).elementHandle();
      await view.pro("selectTask", "step:readme");
      await old.waitForElementState("hidden");
      assert.equal(await field(page).inputValue(), "And the sums");
    }));

  test("asks before the changes of a copy are lost", () =>
    shown({}, { answers: { "coderun.cancel": done() } }, async (view, page) => {
      await button(page, "Stop").click();
      const ask = page.getByRole("alertdialog").or(page.getByRole("dialog"));
      await ask.getByText("The changes in the copy list-by-month are deleted.").waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.textContent), "Cancel");
      await page.keyboard.press("Enter");
      await ask.waitFor({ state: "detached" });
      assert.deepEqual(await view.calls("coderun.cancel"), []);
      await button(page, "Stop").click();
      await ask.getByRole("button", { name: "Stop", exact: true }).click();
      await ask.waitFor({ state: "detached" });
      assert.deepEqual(
        (await view.calls("coderun.cancel")).map(({ run }) => run),
        [LIST],
      );
    }));

  const failure = { code: null, text: "The agent's program ended.", args: null };
  test("says what failed, tries again and discards", () =>
    shown(
      (run) => ({
        ...agentWith("a", { state: "failed", attempt: 3, failure })(run),
        state: "blocked",
        block: "taskFailed",
      }),
      { answers: { "coderun.retry": done(), "coderun.reject": done() } },
      async (view, page) => {
        await state(page).getByText("Failed after 3 attempts").waitFor();
        await state(page).getByText("The agent's program ended.").waitFor();
        await button(page, "Discard").click();
        await page.getByText("Discard this work?").waitFor();
        await page.keyboard.press("Escape");
        assert.deepEqual(await view.calls("coderun.reject"), []);
        await button(page, "Try again").click();
        const [{ run, agent }] = await askedFor(view, "coderun.retry");
        assert.deepEqual([run, agent], [LIST, "a"]);
      },
    ));

  test("says in the folder what an error stopped, and takes the next message", () =>
    shown(
      {},
      {
        change: inFolder,
        answers: { "session.send": done() },
      },
      async (view, page) => {
        await state(page).getByText("Finished", { exact: true }).waitFor();
        const id = Number(listTask().split(":")[1]);
        const { events } = answerOf(WORK, "app.events", { project: PROJECT });
        const first = events.find((one) => one.id === id);
        const at = await page.evaluate(() => window.harness.sample.now);
        const said = "The agent stopped: You have reached your limit.";
        const error = { code: null, args: null, text: said };
        await view.happen([
          { ...first, stopped: at },
          {
            ...{ ...first, id: 990_003, at, until: at, kind: "session", files: [] },
            text: { ...error, code: "event.session.failed", args: { reason: said.slice(19) } },
          },
        ]);
        await state(page)
          .getByText(/^Stopped/)
          .waitFor();
        await state(page).getByText(said, { exact: true }).waitFor();
        assert.equal(await button(page, "Try again").count(), 0);
        await field(page).fill("Go on");
        await page.keyboard.press("Enter");
        assert.equal((await askedFor(view, "session.send"))[0].text, "Go on");
      },
    ));

  test("says of finished work in the folder no more than that, whatever became of its changes", () =>
    shown({}, { change: inFolder }, async (view, page) => {
      const says = async () => {
        await page.waitForTimeout(100);
        assert.equal((await state(page).innerText()).trim(), "Finished");
      };
      await state(page).waitFor();
      await says();
      const [edit] = atStep("edit");
      const at = await page.evaluate(() => window.harness.sample.now);
      await view.happen([{ ...edit, id: 990_010, at, until: at }]);
      await says();
      const undo = { ...edit, call: null, actor: "person", prompt: null, kind: "undo" };
      await view.happen([{ ...undo, id: 990_011, at, until: at }]);
      await says();
      // They are there to be looked at all the same.
      await button(page, "Show changes").click();
      assert.equal((await proOf(view, "selected")).key, listTask());
    }));

  test("says in the folder how its agent's program ended, and goes on after LEMON's own end", () =>
    shown(
      {},
      {
        change: ({ state: now }) => {
          Object.assign(
            now.calls.find(({ run }) => run === LIST),
            { run: null, state: "ended", ended: { at: now.now, how: "gone" } },
          );
        },
        answers: { "session.resume": done() },
      },
      async (view, page) => {
        // The conversation of work that is finished can end: the work stays finished.
        await state(page).getByText("Finished", { exact: true }).waitFor();
        const id = Number(listTask().split(":")[1]);
        const { events } = answerOf(WORK, "app.events", { project: PROJECT });
        const first = events.find((one) => one.id === id);
        const at = await page.evaluate(() => window.harness.sample.now);
        const ends = (id, ok, code, args, text) => ({
          ...{ ...first, id, at, until: at, kind: "session", files: [], ok },
          text: { code, args, text },
        });
        const program = { tool: "Claude Code", code: "3", line: "" };
        const exited = "Claude Code exited with code 3.";
        // So it does when its program failed while it waited for the next message.
        await view.happen([ends(990_003, false, "session.error.exited", program, exited)]);
        await page.waitForTimeout(200);
        await state(page).getByText("Finished", { exact: true }).waitFor();
        await view.happen([{ ...first, stopped: at }]);
        await state(page)
          .getByText(/^Stopped/)
          .waitFor();
        await state(page).getByText(exited, { exact: true }).waitFor();
        assert.equal(await button(page, "Go on").count(), 0);
        await view.happen([
          ends(990_004, null, "event.session.interrupted", {}, "Conversation interrupted"),
        ]);
        await state(page)
          .getByText("Interrupted when LEMON or the computer was shut down")
          .waitFor();
        await button(page, "Go on").click();
        assert.equal((await askedFor(view, "session.resume")).length, 1);
      },
    ));

  test("says nothing of an earlier error of its agent once the work was stopped", () =>
    shown({ state: "cancelled" }, {}, async (view, page) => {
      const id = Number(listTask().split(":")[1]);
      const { events } = answerOf(WORK, "app.events", { project: PROJECT });
      const first = events.find((one) => one.id === id);
      const at = await page.evaluate(() => window.harness.sample.now);
      const limit = "You have reached your limit.";
      const told = { ...first, at, until: at, actor: "claude-code", files: [] };
      const failed = { code: "event.session.failed", args: { reason: limit } };
      await view.happen([
        { ...first, stopped: at },
        { ...told, id: 990_003, kind: "session", text: { ...failed, text: limit } },
        { ...told, id: 990_004, kind: "message", text: { code: null, args: null, text: "Later." } },
      ]);
      await messages(page).last().getByText("Later.").waitFor();
      assert.equal((await state(page).innerText()).trim(), "Stopped");
    }));

  test("goes on after the computer was off", () =>
    shown({ interrupted: true }, { answers: { "coderun.resume": done() } }, async (view, page) => {
      await state(page).getByText("Interrupted when LEMON or the computer was shut down").waitFor();
      await button(page, "Go on").click();
      assert.equal((await askedFor(view, "coderun.resume"))[0].run, LIST);
    }));

  test("is finished and waits to be applied", () =>
    shown(
      (run) => ({ ...agentWith("a", { state: "done" })(run), state: "verified" }),
      {},
      async (view, page) => {
        await state(page).getByText("Finished, not applied yet").waitFor();
        await state(page).getByRole("button").click();
        assert.deepEqual(await proOf(view, "dialog"), { kind: "apply", run: LIST });
      },
    ));

  test("goes on in the newer copy after its result was checked again, without a field", () =>
    shown({ state: "verified" }, {}, async (view, page) => {
      const { calls } = await page.evaluate(() => window.harness.sample.state);
      const next = `${LIST}-2`;
      const stand = async (change) => {
        await view.answer("coderun.list", done(checkedAgain(LIST, change)));
        await view.put({ calls: callsAgain(calls, LIST) });
      };
      await field(page).waitFor();
      await stand({ state: "verifying" });
      await state(page).getByText("Checking the result on the folder as it is now…").waitFor();
      const copy = page.locator(".start-work-where code");
      assert.match(await copy.innerText(), /-2$/);
      assert.equal(await field(page).count(), 0, "its conversation ended with the older copy");
      assert.equal(await messages(page).count(), 3, "what was said stays");
      assert.ok(await button(page, "Stop").isEnabled());
      await stand({ state: "verified" });
      await button(page, "Check and apply").click();
      assert.deepEqual(await proOf(view, "dialog"), { kind: "apply", run: next });
      await page.keyboard.press("Escape");
      await button(page, "Show changes").click();
      const { run, letter } = await proOf(view, "selected");
      assert.deepEqual([run, letter], [next, "a"]);
    }));

  test("has no field once it is applied, and says when that was", () =>
    shown(
      ({ createdAt }) => ({
        state: "approved",
        applied: { files: [], at: createdAt + 60_000, change: "c", episode: 1 },
      }),
      {},
      async (view, page) => {
        await state(page)
          .getByText(/^Applied at 14:3/)
          .waitFor();
        assert.equal(await field(page).count(), 0);
        assert.equal(await button(page, "Stop").count(), 0);
        assert.ok(await button(page, "Show changes").isEnabled());
      },
    ));

  test("is told also when many newer tasks came after it", () => {
    const applied = { files: [], at: 0, change: "c", episode: 1 };
    const { runs } = runsWith(LIST, { state: "approved", applied });
    const older = done({ runs: runs.filter(({ id }) => id === LIST) });
    const newest = done({ runs: runs.filter(({ id }) => id !== LIST) });
    const answers = { "coderun.list": newest, [olderRun(LIST)]: older };
    return shown({}, { answers }, async (view, page) => {
      await state(page)
        .getByText(/^Applied at/)
        .waitFor();
      assert.equal(await page.locator(".start-work-where code").innerText(), "list-by-month");
      assert.equal(await field(page).count(), 0, "it takes no message");
      assert.equal(await button(page, "Stop").count(), 0);
      const asked = await view.calls("coderun.list");
      assert.equal(asked.filter(({ run }) => run === LIST).length, 1, JSON.stringify(asked));
    });
  });

  test("keeps its place with a title of 200 letters", () =>
    shown({}, {}, async (view, page) => {
      const title = "Group the list by month and then ".repeat(7).slice(0, 200);
      const calls = await page.evaluate(() => window.harness.sample.state.calls);
      await view.put({
        calls: calls.map((one) => (one.run === "run-list" ? { ...one, title } : one)),
      });
      const box = await field(page).boundingBox();
      assert.ok(box.y + box.height <= 900);
      const wide = await page.evaluate(() => {
        const panel = document.querySelector(".start-work");
        return panel.scrollWidth - panel.clientWidth;
      });
      assert.equal(wide, 0);
    }));
});

/** The day with a Run of two agents on the same work. */
test("a message goes to the agent that is chosen", () => {
  const address = WORK;
  return inWindow(
    {
      address,
      answers: {
        "session.send": done(),
        "coderun.list": done(
          runsWith(LIST, ({ agents: [first] }) => ({
            agents: [
              { ...first, session: 1 },
              {
                ...first,
                id: "b",
                letter: "b",
                tool: "codex",
                branch: "lemonade/list-codex",
                session: 2,
              },
            ],
          })),
        ),
      },
      change: ({ state: now }) => {
        const call = now.calls.find(({ run }) => run === LIST);
        now.calls.push({ ...call, id: "codex/list-b", agent: "codex", session: 2 });
      },
    },
    async (view, page) => {
      await view.pro("selectTask", listTask());
      await messages(page).first().waitFor();
      const codex = page.getByRole("radio", { name: /Codex/ });
      assert.ok(await page.getByRole("radio", { name: /Claude Code/ }).isChecked());
      await page.locator(".start-work-who label").last().click();
      assert.ok(await codex.isChecked());
      await page.getByRole("tabpanel", { name: "Properties" }).getByText("list-codex").waitFor();
      await page.getByRole("textbox", { name: "Message to Codex" }).fill("Use one heading");
      await page.keyboard.press("Enter");
      const [{ session }] = await askedFor(view, "session.send");
      assert.equal(session, 2);
    },
  );
});
