// The field for a message and the buttons of a conversation (ui/say, docs/inside.md section 3), alone
// on a page, as the canvas and the timeline draw them.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { measure, measureControls } from "../measure.ts";
import { openSay } from "./page.ts";
import { inStates, STATES } from "./states.mjs";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const DONE = { result: {} };
const ANSWERS = {
  ...{ "session.send": DONE, "session.pause": DONE, "session.stop": DONE },
  ...{ "session.continue": DONE, "session.resume": DONE, "coderun.cancel": DONE },
};
/** The second press of a double click counts for nothing. */
const PAUSE = 750;
const TALL = { width: 640, height: 2600 };

async function withSay(states, options, run) {
  const view = await openSay(harness, {
    ...{ scene: "lite-now", size: TALL, answers: ANSWERS, change: inStates(states) },
    ...options,
  });
  try {
    await run(view, view.page);
    assert.deepEqual(view.problems, []);
  } finally {
    await view.close();
  }
}
const part = (page, name) => page.locator(`[data-call$="/${name}"]`);
const field = (page, name) => part(page, name).getByRole("textbox");
/** The buttons of the field and of the line below it, and those of the `Controls` alone. */
const buttonsOf = async (page, name) => {
  const texts = (box) =>
    box.getByRole("button").evaluateAll((all) =>
      all.map((one) =>
        [...one.childNodes]
          .filter((node) => node.nodeType === 3)
          .map((node) => node.data)
          .join(""),
      ),
    );
  return [
    await texts(part(page, name).locator(".say")),
    await texts(part(page, name).locator(":scope > .say-controls")),
  ];
};
const button = (page, name, text) =>
  part(page, name)
    .locator(":scope > .say-controls")
    .getByRole("button", { name: text, exact: true });
/** What went to a method, without the change it goes under. */
const sent = async (view, method, change = "change") =>
  (await view.calls(method)).map(({ [change]: id, ...params }) => {
    assert.match(String(id), /^[0-9a-f-]{36}$/);
    return params;
  });

const EN = {
  now: [null, ["Send", "Pause", "Stop"], ["Pause", "Stop"]],
  tool: ["Codex reads it at its next tool call.", ["Send", "Pause", "Stop"], ["Pause", "Stop"]],
  turn: [
    "Sent when this turn ends. LEMON goes on with the conversation then.",
    ["Send", "Pause", "Stop"],
    ["Pause", "Stop"],
  ],
  takes: [
    "LEMON goes on with this conversation. Its terminal does not show what follows.",
    ["Send"],
    [],
  ],
  never: ["Cursor takes messages in its own chat.", ["Pause", "Stop"], ["Pause", "Stop"]],
  apart: ["Sent when this turn ends. LEMON goes on with the conversation then.", ["Send"], []],
  waiting: [null, ["Send", "Pause", "Stop"], ["Pause", "Stop"]],
  paused: [
    "Sent when this turn ends. LEMON goes on with the conversation then.",
    ["Continue"],
    ["Continue"],
  ],
  stopping: [
    "Sent when this turn ends. LEMON goes on with the conversation then.",
    ["Send", "Stopping…"],
    ["Stopping…"],
  ],
  ended: [
    "LEMON goes on with this conversation. Its terminal does not show what follows.",
    ["Send", "Go on here"],
    ["Go on here"],
  ],
  unread: ["LEMON has not read this conversation yet.", [], []],
};
const KO = {
  now: [null, ["보내기", "일시 중지", "중지"], ["일시 중지", "중지"]],
  tool: [
    "Codex가 다음 도구 호출 때 읽습니다.",
    ["보내기", "일시 중지", "중지"],
    ["일시 중지", "중지"],
  ],
  turn: [
    "이 턴이 종료되면 보냅니다. 그때부터 LEMON이 대화를 이어 갑니다.",
    ["보내기", "일시 중지", "중지"],
    ["일시 중지", "중지"],
  ],
  takes: ["LEMON이 이 대화를 이어 갑니다. 이후 내용은 터미널에 나오지 않습니다.", ["보내기"], []],
  never: [
    "Cursor는 자체 채팅에서 메시지를 받습니다.",
    ["일시 중지", "중지"],
    ["일시 중지", "중지"],
  ],
  apart: ["이 턴이 종료되면 보냅니다. 그때부터 LEMON이 대화를 이어 갑니다.", ["보내기"], []],
  waiting: [null, ["보내기", "일시 중지", "중지"], ["일시 중지", "중지"]],
  paused: ["이 턴이 종료되면 보냅니다. 그때부터 LEMON이 대화를 이어 갑니다.", ["계속"], ["계속"]],
  stopping: [
    "이 턴이 종료되면 보냅니다. 그때부터 LEMON이 대화를 이어 갑니다.",
    ["보내기", "중지하는 중…"],
    ["중지하는 중…"],
  ],
  ended: [
    "LEMON이 이 대화를 이어 갑니다. 이후 내용은 터미널에 나오지 않습니다.",
    ["보내기", "여기서 이어 가기"],
    ["여기서 이어 가기"],
  ],
  unread: ["LEMON이 아직 이 대화를 읽지 못했습니다.", [], []],
};

describe("each way of a message and each hold", { concurrency: 4 }, () => {
  for (const [language, expected] of Object.entries({ en: EN, ko: KO }))
    for (const scene of ["lite-now", "pro-now"])
      for (const theme of ["light", "dark"])
        test(`is said and has its buttons: ${scene}, ${language}, ${theme}`, () =>
          withSay(Object.keys(STATES), { scene, language, theme }, async (_view, page) => {
            for (const [name, [line, beside, own]] of Object.entries(expected)) {
              const lines = part(page, name).locator(".say-foot > p");
              assert.deepEqual(await lines.allInnerTexts(), line === null ? [] : [line], name);
              const hasField = name !== "never" && name !== "unread";
              assert.equal(await field(page, name).count(), hasField ? 1 : 0, name);
              assert.deepEqual(await buttonsOf(page, name), [beside, own], name);
              if (hasField && line !== null)
                assert.equal(
                  await field(page, name).evaluate(
                    (one) =>
                      document.getElementById(one.getAttribute("aria-describedby")).innerText,
                  ),
                  line,
                );
            }
            const marks = await page.locator(".say-mark").allInnerTexts();
            assert.deepEqual(
              marks,
              language === "ko" ? ["LEMON에서 진행 중", "일시 중지됨"] : ["In LEMON", "Paused"],
            );
            const quiet = ":disabled";
            assert.deepEqual(await measure(page, { within: ".page-say", quiet }), []);
            assert.deepEqual(await measureControls(page, { within: ".page-say" }), []);
          }));

  test("fits into a window of 360", () =>
    withSay(Object.keys(STATES), { size: { width: 360, height: 3000 } }, async (_view, page) => {
      await field(page, "turn").fill("a".repeat(400));
      assert.deepEqual(await measure(page, { within: ".page-say", quiet: ":disabled" }), []);
      const out = await page
        .locator(".page-say *")
        .evaluateAll((all) =>
          all
            .map((one) => ({ is: one.className, ...one.getBoundingClientRect().toJSON() }))
            .filter(({ left, right }) => left < 0 || right > 360),
        );
      assert.deepEqual(out, []);
    }));

  test("a conversation LEMON went on with is marked, and work of the app is not", () =>
    withSay(["now", "waiting"], {}, async (view, page) => {
      assert.deepEqual(await page.locator(".say-mark").allInnerTexts(), ["In LEMON"]);
      const calls = await page.evaluate(() => window.harness.sample.state.calls);
      await view.put({ calls: calls.map((call) => ({ ...call, origin: "app" })) });
      await page.locator(".say-mark").waitFor({ state: "detached" });
    }));

  test("nothing is sent into an earlier moment", () =>
    withSay(["now"], { hash: "#past" }, async (_view, page) => {
      assert.equal(await page.getByRole("textbox").count(), 0);
      const said = "This is an earlier moment. Messages are sent from the present.";
      assert.equal(await page.locator(".say-never").innerText(), said);
    }));
});

describe("the field", { concurrency: 4 }, () => {
  test("sends with Ctrl Enter and with its button, and Enter begins a line", () =>
    withSay(["turn"], {}, async (view, page) => {
      const send = part(page, "turn").getByRole("button", { name: "Send" });
      assert.equal(await send.getAttribute("aria-keyshortcuts"), "Control+Enter");
      assert.equal(await send.locator("kbd").innerText(), "Ctrl Enter");
      assert.ok(await send.isDisabled(), "there is nothing to send");
      await field(page, "turn").click();
      await page.keyboard.type("Use fixtures");
      await page.keyboard.press("Enter");
      await page.keyboard.type("for the dates");
      assert.deepEqual(await sent(view, "session.send"), []);
      await page.keyboard.press("Control+Enter");
      await page.waitForFunction(() => document.querySelector("textarea").value === "");
      await page.waitForTimeout(PAUSE);
      await page.keyboard.type("And one more");
      await send.click();
      await page.waitForFunction(() => document.querySelector("textarea").value === "");
      // The person goes on writing where they were.
      assert.ok(await field(page, "turn").evaluate((one) => one === document.activeElement));
      assert.deepEqual(await sent(view, "session.send"), [
        { session: 1, text: "Use fixtures\nfor the dates" },
        { session: 1, text: "And one more" },
      ]);
    }));

  test("grows from one line to six, and scrolls after that", () =>
    withSay(["turn"], {}, async (_view, page) => {
      const height = () => field(page, "turn").evaluate((one) => one.clientHeight);
      const heights = [];
      for (let lines = 1; lines <= 9; lines++) {
        await field(page, "turn").fill(Array(lines).fill("line").join("\n"));
        heights.push(await height());
      }
      const [one] = heights;
      assert.deepEqual(
        heights.map((height) => (height - one) / 20),
        [0, 1, 2, 3, 4, 5, 5, 5, 5],
      );
      assert.ok(await field(page, "turn").evaluate((one) => one.scrollHeight > one.clientHeight));
    }));

  test("takes 20,000 characters at most", () =>
    withSay(["turn"], {}, async (_view, page) => {
      assert.equal(await field(page, "turn").getAttribute("maxlength"), "20000");
    }));

  test("keeps a message the host did not take, with the reason, until it is taken or given up", () =>
    withSay(
      ["turn", "takes"],
      { answers: { ...ANSWERS, "session.send": { error: { message: "Not now." } } } },
      async (view, page) => {
        await field(page, "turn").fill("Use fixtures");
        await page.keyboard.press("Control+Enter");
        const reason = part(page, "turn").getByRole("alert");
        await reason.waitFor();
        assert.equal(await reason.innerText(), "Not now.");
        assert.equal(await field(page, "turn").inputValue(), "Use fixtures");
        assert.equal(await part(page, "takes").getByRole("alert").count(), 0);
        await page.waitForTimeout(PAUSE);
        await view.answer("session.send", DONE);
        await page.keyboard.press("Control+Enter");
        await reason.waitFor({ state: "detached" });
        assert.equal(await field(page, "turn").inputValue(), "");
        // The same words a second time are the same message, only when its answer was lost.
        assert.equal((await sent(view, "session.send")).length, 2);
      },
    ));

  test("sends nothing while a message is on its way or the host is away, and keeps what is typed", () =>
    withSay(
      ["turn"],
      { answers: { ...ANSWERS, "session.send": { never: true } } },
      async (view, page) => {
        await field(page, "turn").fill("Use fixtures");
        await page.keyboard.press("Control+Enter");
        const send = part(page, "turn").getByRole("button", { name: "Send" });
        await page.waitForFunction(() => document.querySelector(".say-send[aria-busy]"));
        await page.waitForTimeout(PAUSE);
        await page.keyboard.press("Control+Enter");
        await send.click({ force: true });
        assert.equal((await view.calls("session.send")).length, 1);
        assert.equal(await field(page, "turn").inputValue(), "Use fixtures");
      },
    ));

  test("is off while the host is away", () =>
    withSay(["turn"], {}, async (view, page) => {
      await field(page, "turn").fill("Use fixtures");
      await view.send({ type: "host", host: { state: "away" } });
      const send = part(page, "turn").getByRole("button", { name: "Send" });
      await page.waitForFunction(() => document.querySelector(".say-send:disabled"));
      assert.ok(await send.isDisabled());
      assert.ok(await button(page, "turn", "Stop").isDisabled());
      await field(page, "turn").press("Control+Enter");
      assert.equal((await view.calls("session.send")).length, 0);
      assert.equal(await field(page, "turn").inputValue(), "Use fixtures");
    }));

  test("goes on with a paused conversation, with what is typed or without a word", () =>
    withSay(["paused"], {}, async (view, page) => {
      const go = part(page, "paused").locator(".say-send");
      await go.click();
      await page.waitForTimeout(PAUSE);
      await field(page, "paused").fill("Skip the readme");
      await page.keyboard.press("Control+Enter");
      await page.waitForFunction(() => document.querySelector("textarea").value === "");
      assert.deepEqual(await sent(view, "session.continue"), [
        { session: 1 },
        { session: 1, text: "Skip the readme" },
      ]);
    }));
});

describe("the buttons", { concurrency: 4 }, () => {
  test("say that a hold comes with the next tool call, only where a hook has it", () =>
    withSay(["turn", "now"], {}, async (_view, page) => {
      const tips = (name) =>
        part(page, name)
          .locator(":scope > .say-controls button")
          .evaluateAll((all) => all.map((one) => one.dataset.tip ?? null));
      assert.deepEqual(await tips("turn"), [
        "Pauses at the agent’s next tool call",
        "Stops at the agent’s next tool call",
      ]);
      assert.deepEqual(await tips("now"), [null, null]);
    }));

  test("ask the host once each, and are off until the conversation shows it", () =>
    withSay(["turn", "paused", "ended"], {}, async (view, page) => {
      await button(page, "turn", "Pause").click();
      assert.ok(await button(page, "turn", "Pause").isDisabled());
      assert.ok(await button(page, "turn", "Stop").isDisabled());
      await page.waitForTimeout(PAUSE);
      await button(page, "paused", "Continue").click();
      await page.waitForTimeout(PAUSE);
      await button(page, "ended", "Go on here").click();
      assert.deepEqual(await sent(view, "session.pause"), [{ session: 1 }]);
      assert.deepEqual(await sent(view, "session.continue"), [{ session: 2 }]);
      assert.deepEqual(await sent(view, "session.resume"), [{ session: 3 }]);
      const calls = await page.evaluate(() => window.harness.sample.state.calls);
      const held = calls.map((call) =>
        call.id.endsWith("/turn") ? { ...call, reach: { ...call.reach, hold: "pause" } } : call,
      );
      await view.put({ calls: held });
      await button(page, "turn", "Continue").waitFor();
    }));

  test("say why the host did not do it, where it was pressed", () =>
    withSay(
      ["turn"],
      { answers: { ...ANSWERS, "session.stop": { error: { message: "The agent is gone." } } } },
      async (_view, page) => {
        await button(page, "turn", "Stop").click();
        const alerts = part(page, "turn").getByRole("alert");
        await alerts.waitFor();
        assert.deepEqual(await alerts.allInnerTexts(), ["The agent is gone."]);
        assert.equal(await part(page, "turn").locator(".say [role=alert]").count(), 0);
        assert.ok(await button(page, "turn", "Stop").isEnabled());
      },
    ));

  test("ask before work in a copy is stopped, and name what is deleted", () => {
    const inCopy = (sample) => {
      inStates(["now"])(sample);
      Object.assign(sample.state.calls[0], { origin: "app", run: "run-1" });
    };
    const branches = ["lemonade/month-claude", "lemonade/month-codex"];
    const run = { id: "run-1", agents: branches.map((branch) => ({ branch })) };
    const answers = { ...ANSWERS, "coderun.list": { result: { runs: [run] } } };
    return withSay([], { change: inCopy, answers }, async (view, page) => {
      const ask = page.getByRole("alertdialog").or(page.getByRole("dialog"));
      await button(page, "now", "Stop").click();
      await ask
        .filter({ hasText: "The changes in the copies month-claude, month-codex are deleted." })
        .waitFor();
      await ask.getByRole("button", { name: "Cancel" }).click();
      await ask.waitFor({ state: "detached" });
      assert.deepEqual(await sent(view, "coderun.cancel", "command"), []);
      await button(page, "now", "Stop").click();
      await ask.getByRole("button", { name: "Stop", exact: true }).click();
      await ask.waitFor({ state: "detached" });
      assert.deepEqual(await sent(view, "coderun.cancel", "command"), [{ run: "run-1" }]);
      assert.deepEqual(await view.calls("session.stop"), []);
    });
  });
});
