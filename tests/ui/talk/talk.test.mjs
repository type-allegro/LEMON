// What the tab `Conversation` says and does (docs/inside.md section 3, docs/desktop.md 12.10 and 14.7):
// the conversation and the menu of the others, the messages, and the buttons of work that was started in
// the app.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { settled } from "../bench/open.ts";
import { eventsOf } from "../story/events.ts";
import { momentOf, time } from "../story/engine.ts";
import {
  chosen,
  CLAUDE,
  CODEX,
  COPY_A,
  COPY_B,
  CURSOR,
  LINES,
  LONG,
  openTalk,
  OUTPUT,
  PROJECT,
  REASON,
  RUN,
  runsOf,
} from "./scenes.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const AT_ONCE = { concurrency: 4 };
/** A press right after another one is taken for the same (ui/state/decide.ts). */
const PRESS_MS = 750;

const inTab = async (options, run) => {
  const view = await openTalk(harness, options);
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
};
const head = (page) => page.locator(".tl-talk-head");
/** The button that opens the menu of the conversations: the head has the buttons of the conversation too. */
const menu = (page) => head(page).locator("button.tl-talk-one");
const block = (page) => page.locator(".tl-talk-work");
const list = (page) => page.locator(".tl-talk-list");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const buttonsOf = (page) => block(page).locator(".tl-answers").getByRole("button").allInnerTexts();
/** What was decided. Each decision has an ID of its own, so that it counts once. */
const sent = async (view, method) =>
  (await view.calls(method)).map(({ command, change, ...params }) => {
    assert.equal(typeof (command ?? change), "string");
    return params;
  });
const eventsAt = (scene) => eventsOf(momentOf(scene)).map(({ event }) => event);

describe("a conversation that was called", AT_ONCE, () => {
  for (const [language, me, state] of [
    ["en", "You", "Waiting"],
    ["ko", "나", "답 대기"],
  ])
    test(`has its line, its messages with every line, and the field, in ${language}`, () =>
      inTab({ at: "called", language }, async (view, page) => {
        const line = await head(page).innerText();
        assert.match(line, /월 예산 한도/);
        assert.ok(line.includes(state), line);
        assert.equal(await head(page).getByRole("img", { name: "Claude" }).count(), 1);
        assert.equal((await head(page).boundingBox()).height, 32);

        const said = eventsAt("pro-now").filter(
          ({ call, kind }) => call === CLAUDE && ["prompt", "message"].includes(kind),
        );
        const rows = list(page).getByRole("listitem");
        assert.equal(await rows.count(), said.length);
        const whos = await rows.locator("header b").allInnerTexts();
        assert.deepEqual(
          whos,
          said.map(({ kind }) => (kind === "prompt" ? me : "Claude Code")),
        );
        // The oldest first, each with its time.
        const times = await rows.locator("time").allInnerTexts();
        assert.deepEqual(times, times.toSorted());
        const at = said.findIndex(({ id }) => id === LONG);
        const text = await rows.nth(at).locator("p").innerText();
        assert.equal(text, LINES.join("\n").replaceAll("`", "").replaceAll("**", ""));
        assert.equal(await rows.nth(at).locator("code").innerText(), "limits.json");

        // It is no work of the app. The field and the buttons are those of the conversation, in the look
        // of the timeline.
        assert.equal(await block(page).count(), 0);
        const field = page.locator("[data-say]");
        assert.equal(await field.getAttribute("data-say"), CLAUDE);
        assert.match(await field.getAttribute("class"), /\bkit-pro\b/);
        assert.equal(await field.getByRole("textbox").count(), 1);
        // Its buttons stand below the field, as in the bar of the canvas: the head keeps its room for the name.
        const controls = field.locator("[data-say-controls]");
        assert.equal(await head(page).getByRole("button").count(), 1);
        assert.deepEqual(
          [
            await controls.getAttribute("data-say-controls"),
            await controls.getAttribute("data-small"),
          ],
          [CLAUDE, "true"],
        );
        assert.match(await controls.getAttribute("class"), /\bkit-pro\b/);
      }));

  test("says that LEMON runs it, once LEMON went on with it", async () => {
    await inTab({ at: "lemon" }, async (_, page) =>
      assert.match(await head(page).innerText(), /Working\s*In LEMON/),
    );
    await inTab({ at: "lemon", language: "ko" }, async (_, page) =>
      assert.match(await head(page).innerText(), /LEMON에서 진행 중/),
    );
    // Work that was started in the app is there from its beginning.
    await inTab({ at: "running" }, async (_, page) =>
      assert.doesNotMatch(await head(page).innerText(), /In LEMON/),
    );
  });

  test("says how the person holds it, and that the host is away", () =>
    inTab({ at: "codex" }, async (view, page) => {
      const calls = await page.evaluate(() => window.harness.sample.state.calls);
      const holding = (hold) =>
        calls.map((one) => (one.id === CODEX ? { ...one, reach: { ...one.reach, hold } } : one));
      await view.put({ calls: holding("pause") });
      await head(page).getByText("Paused").waitFor();
      await view.put({ calls: holding("stop") });
      await head(page).getByText("Stopped").waitFor();
      await view.send({ type: "host", host: { state: "away" } });
      await head(page).getByText("No updates").waitFor();
      assert.ok((await list(page).getByRole("listitem").count()) > 0);
    }));

  test("without a message says so in one line", async () => {
    await inTab({ at: "empty" }, async (_, page) =>
      assert.equal(await list(page).innerText(), "No messages yet"),
    );
    await inTab({ at: "empty", language: "ko" }, async (_, page) =>
      assert.equal(await list(page).innerText(), "아직 메시지가 없습니다"),
    );
  });

  test("does not say so while what was said is still being read", () =>
    inTab(
      {
        at: "empty",
        change: ({ state }) => state.calls.forEach((call) => (call.reading = 0.4)),
      },
      async (_, page) => assert.equal(await list(page).innerText(), ""),
    ));
});

describe("the menu of the conversations", AT_ONCE, () => {
  test("has those that live first, and a press shows another one", () =>
    inTab(
      {
        at: "called",
        change: ({ state }) => {
          const codex = state.calls.find(({ id }) => id === CODEX);
          Object.assign(codex, { state: "ended", ended: { at: time(40), how: "closed" } });
        },
      },
      async (view, page) => {
        await menu(page).click();
        const rows = page.getByRole("menuitemcheckbox");
        const texts = await rows.allInnerTexts();
        assert.equal(texts.length, 5);
        assert.match(texts[0], /월 예산 한도\s*Waiting/);
        assert.match(texts[4], /보고서 속도\s*Ended 14:30/);
        assert.deepEqual(await rows.evaluateAll((all) => all.map((one) => one.ariaChecked)), [
          "true",
          "false",
          "false",
          "false",
          "false",
        ]);
        await rows.filter({ hasText: "사용 설명" }).click();
        await page.locator(`[data-say="${CURSOR}"]`).waitFor({ state: "attached" });
        assert.equal((await chosen(view)).call, CURSOR);
        assert.match(await list(page).innerText(), /Cursor/);
      },
    ));

  test("is no menu where the project has one conversation", () =>
    inTab(
      {
        at: "called",
        change: ({ state }) =>
          (state.calls = state.calls.filter(
            ({ id, project }) => project !== PROJECT || id === CLAUDE,
          )),
      },
      async (_, page) => {
        assert.match(await head(page).innerText(), /월 예산 한도/);
        assert.equal(await menu(page).count(), 0);
      },
    ));

  test("begins anew in another project", () =>
    inTab({ at: "codex" }, async (view, page) => {
      await page.evaluate(async () => {
        const { useView } = await window.harness.app.view();
        useView.getState().showProject("w-shop-web");
      });
      await settled(view);
      const { call, right } = await chosen(view);
      assert.deepEqual([call, right], [null, "turn"]);
    }));
});

describe("the messages", AT_ONCE, () => {
  const placeOf = (page) =>
    list(page).evaluate((box) => ({
      top: box.scrollTop,
      left: Math.round(box.scrollHeight - box.scrollTop - box.clientHeight),
    }));
  /** One more message of the followed conversation. */
  const say = async (view, page, id) => {
    const last = eventsAt("pro-now").findLast(
      ({ call, kind }) => call === CLAUDE && kind === "message",
    );
    const text = { code: "x", args: {}, text: `Message ${id}` };
    await view.happen([{ ...last, id, at: last.at + id, until: last.at + id, text }]);
    await list(page).getByText(`Message ${id}`).waitFor({ state: "attached" });
  };

  test("stay at their end, let go when somebody reads further up, and follow again", () =>
    inTab({ at: "called" }, async (view, page) => {
      assert.equal((await placeOf(page)).left, 0);
      await say(view, page, 90_001);
      assert.equal((await placeOf(page)).left, 0);

      await list(page).hover();
      await page.mouse.wheel(0, -5000);
      await page.waitForFunction(() => document.querySelector(".tl-talk-list").scrollTop === 0);
      await say(view, page, 90_002);
      assert.equal((await placeOf(page)).top, 0);

      await page.mouse.wheel(0, 5000);
      await page.waitForFunction(() => {
        const box = document.querySelector(".tl-talk-list");
        return box.scrollHeight - box.scrollTop - box.clientHeight < 2;
      });
      await say(view, page, 90_003);
      assert.equal((await placeOf(page)).left, 0);
    }));

  test("stay at their end when their place gets smaller", () =>
    inTab({ at: "called" }, async (_, page) => {
      await page.setViewportSize({ width: 1440, height: 640 });
      await page.waitForTimeout(100);
      assert.ok((await placeOf(page)).left < 2);
    }));

  test("of an earlier time are asked for when somebody reads up to them", () => {
    const events = eventsAt("pro-now");
    const kept = events.filter(({ id }) => id >= LONG);
    const older = events.filter(({ id }) => id < LONG);

    return inTab(
      {
        at: "called",
        answers: {
          [`app.events ${JSON.stringify({ project: PROJECT, limit: 1000 })}`]: {
            result: { events: kept, more: true, seq: 1 },
          },
          [`app.events ${JSON.stringify({ project: PROJECT, before: kept[0].id, limit: 5000 })}`]: {
            result: { events: older, more: false, seq: 1 },
          },
        },
      },
      async (view, page) => {
        await list(page).hover();
        await page.mouse.wheel(0, -5000);
        await list(page).getByText("list에 --json 추가").waitFor({ state: "attached" });
        const asked = await view.calls("app.events");
        assert.ok(asked.some(({ before }) => before === kept[0].id));
      },
    );
  });

  test("that did not arrive, and that nobody confirmed, say so", () =>
    inTab({ at: "called" }, async (view, page) => {
      const first = eventsAt("pro-now").find(({ id }) => id === LONG);
      const more = (id, change) => ({
        ...{ ...first, id, at: time(41), until: time(41), ...change },
        text: { code: "x", args: {}, text: `Message ${id}` },
      });
      await view.happen([
        more(90_001, { ok: false, calls: [], stopped: time(41) }),
        more(90_002, { unsure: "turn" }),
      ]);
      await list(page).getByText("Message 90002").waitFor({ state: "attached" });
      const text = await list(page).innerText();
      assert.match(text, /did not confirm this message/);
    }));
});

describe("work that was started in the app", AT_ONCE, () => {
  /** The line, and the buttons under it. */
  const STATES = {
    running: [null, null, []],
    waiting: ["Waits for your answer", "답 대기 중입니다", ["Show the request"]],
    ready: [
      "Finished, not applied yet",
      "완료되었고 아직 적용하지 않았습니다",
      ["Check and apply"],
    ],
    applied: ["Applied at 14:30", "14:30에 적용함", []],
    failed: ["Failed after 3 attempts", "3번 시도하고 실패", ["Try again", "Discard"]],
    checks: [
      "The checks of the result failed",
      "결과의 검사가 실패했습니다",
      ["Try again", "Discard"],
    ],
    paused: ["Paused", "일시 중지됨", ["Go on"]],
    interrupted: [
      "Interrupted when LEMON or the computer was shut down",
      "LEMON이나 컴퓨터가 꺼져 중단되었습니다",
      ["Go on", "Discard"],
    ],
    stopped: ["Stopped", "중지됨", []],
  };
  const KO = {
    "Show the request": "요청 보기",
    "Check and apply": "확인하고 적용",
    "Try again": "다시 시도",
    Discard: "버리기",
    "Go on": "이어서 하기",
  };
  for (const [at, [en, ko, buttons]] of Object.entries(STATES))
    test(`says how it stands and what can be done: ${at}`, async () => {
      for (const [language, line] of Object.entries({ en, ko }))
        await inTab({ at, language }, async (_, page) => {
          const status = block(page).getByRole("status");
          assert.deepEqual(await status.allInnerTexts(), line === null ? [] : [line]);
          assert.deepEqual(
            await buttonsOf(page),
            buttons.map((name) => (language === "ko" ? KO[name] : name)),
          );
          const where = await block(page).locator(".tl-talk-where > span").innerText();
          assert.match(where, language === "ko" ? /워크트리 t[34]$/ : /in the copy t[34]$/);
          assert.ok((await list(page).getByRole("listitem").count()) > 0);
        });
    });

  test("says why it failed, and tries again once", () =>
    inTab({ at: "failed" }, async (view, page) => {
      await view.answer("coderun.retry", { result: {} });
      assert.ok((await block(page).innerText()).includes(REASON));
      await button(page, "Try again").dblclick();
      await settled(view);
      assert.deepEqual(await sent(view, "coderun.retry"), [{ run: RUN, agent: "b" }]);
    }));

  test("can be tried again when it failed again", () => {
    const failed = (attempt) =>
      runsOf("pro-now", ({ agents }) => ({
        ...{ state: "blocked", block: "taskFailed" },
        agents: agents.map((one) =>
          one.letter === "b" ? { ...one, state: "failed", attempt } : one,
        ),
      }));
    return inTab({ at: "failed" }, async (view, page) => {
      await view.answer("coderun.retry", { result: {} });
      await button(page, "Try again").click();
      await settled(view);
      assert.ok(await button(page, "Try again").isDisabled());
      await view.answer("coderun.list", runsOf("pro-now", { state: "running", block: null }));
      await view.put({ runs: 2 });
      await block(page).getByRole("status").waitFor({ state: "detached" });
      await view.answer("coderun.list", failed(4));
      await view.put({ runs: 3 });
      await block(page).getByText("Failed after 4 attempts").waitFor();
      await page.waitForTimeout(PRESS_MS);
      await button(page, "Try again").click();
      await settled(view);
      assert.equal((await sent(view, "coderun.retry")).length, 2);
    });
  });

  test("shows what a check wrote, and tries again with the first agent", () =>
    inTab({ at: "checks" }, async (view, page) => {
      await view.answer("coderun.retry", { result: {} });
      assert.equal(await block(page).locator("code").innerText(), "npm test");
      assert.equal(await block(page).locator("pre").textContent(), OUTPUT);
      await button(page, "Try again").click();
      await settled(view);
      assert.deepEqual(await sent(view, "coderun.retry"), [{ run: RUN, agent: "a" }]);
    }));

  test("asks before the copies go, with the focus on the button that changes nothing", () =>
    inTab({ at: "failed" }, async (view, page) => {
      await view.answer("coderun.reject", { result: {} });
      await button(page, "Discard").click();
      const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /t3, t4/);
      const focused = () => page.evaluate(() => document.activeElement.innerText);
      assert.equal(await focused(), "Cancel");
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual(await view.calls("coderun.reject"), []);
      await button(page, "Discard").click();
      await dialog.getByRole("button", { name: "Discard", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual(await sent(view, "coderun.reject"), [{ run: RUN }]);
    }));

  test("goes on, and says why when the host refuses", () =>
    inTab({ at: "paused" }, async (view, page) => {
      await view.answer("coderun.resume", { error: { message: "The copy is gone." } });
      await button(page, "Go on").click();
      await block(page).getByRole("alert").waitFor();
      assert.match(await block(page).getByRole("alert").innerText(), /The copy is gone\./);
      await view.answer("coderun.resume", { result: {} });
      await page.waitForTimeout(PRESS_MS);
      await button(page, "Go on").click();
      await settled(view);
      assert.deepEqual(await sent(view, "coderun.resume"), [{ run: RUN }, { run: RUN }]);
      assert.equal(await block(page).getByRole("alert").count(), 0);
    }));

  test("leads to the request it waits for, and to its result", async () => {
    await inTab({ at: "waiting" }, async (view, page) => {
      await button(page, "Show the request").click();
      assert.equal((await chosen(view)).right, "turn");
      const asked = await page.evaluate(async () => {
        const { useView } = await window.harness.app.view();
        return useView.getState().request;
      });
      assert.match(asked, new RegExp(`^${RUN}:`));
      await page.locator(`.tl-right .cd-card[data-request="${asked}"]`).waitFor();
    });
    await inTab({ at: "ready" }, async (view, page) => {
      await button(page, "Check and apply").click();
      const { page: open, request } = await chosen(view);
      assert.deepEqual([open, request], ["apply", "r-ready"]);
    });
  });

  test("shows what it changed: in its copy, and in the changes once it is applied", async () => {
    await inTab({ at: "waiting" }, async (view, page) => {
      await button(page, "Show changes").click();
      const { file } = await chosen(view);
      assert.equal(typeof file, "string");
      await page.locator(`.tl-viewer[aria-label="${file}"]`).waitFor();
      assert.match(await page.locator(".tl-vsub").innerText(), /Claude/);
    });
    await inTab({ at: "applied" }, async (view, page) => {
      await button(page, "Show changes").click();
      const { tab, change } = await chosen(view);
      assert.deepEqual([tab, change], ["changes", `run:${RUN}`]);
    });
  });

  test("in the folder stands as its conversation does", () =>
    inTab(
      {
        at: "called",
        change: ({ state }) => {
          const call = state.calls.find(({ id }) => id === CLAUDE);
          Object.assign(call, { origin: "app", state: "idle" });
          state.requests = [];
        },
      },
      async (view, page) => {
        await chosen(view, { call: CLAUDE });
        await block(page).waitFor();
        const text = await block(page).innerText();
        assert.match(text, /Claude Code, in this folder/);
        assert.match(text, /Finished/);
        assert.deepEqual(await buttonsOf(page), []);
        await button(page, "Show changes").click();
        const { tab, change } = await chosen(view);
        assert.equal(tab, "changes");
        assert.match(change, /^(step|prompt|call):/);
      },
    ));

  test("says nothing that its Run has to tell before that is known", () =>
    inTab({ at: "running", answers: { "coderun.list": { never: true } } }, async (_, page) => {
      assert.equal(await block(page).getByRole("status").count(), 0);
      assert.equal(await block(page).getByRole("button").count(), 0);
    }));

  test("shows the newer conversation of an agent that began anew", () =>
    inTab(
      {
        at: "running",
        change: ({ state }) => {
          const before = state.calls.find(({ id }) => id === COPY_B);
          const again = { ...before, id: "claude-code/t4-2", session: 40, called: time(30) };
          Object.assign(before, { state: "ended", ended: { at: time(30), how: "gone" } });
          state.calls = [again, ...state.calls];
        },
        answers: {
          "coderun.list": runsOf("pro-work", ({ agents }) => ({
            agents: agents.map((one) => (one.letter === "b" ? { ...one, session: 40 } : one)),
          })),
        },
      },
      async (_, page) => {
        await page.locator('[data-say="claude-code/t4-2"]').waitFor({ state: "attached" });
        await menu(page).click();
        const names = await page.getByRole("menuitemcheckbox").allInnerTexts();
        assert.equal(names.filter((name) => name.includes("CSV")).length, 2);
      },
    ));

  test("keeps to the agent that is chosen", () =>
    inTab({ at: "checks" }, async (_, page) =>
      assert.equal(await page.locator("[data-say]").getAttribute("data-say"), COPY_A),
    ));
});
