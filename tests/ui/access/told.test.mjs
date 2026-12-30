// What a screen reader hears without a press (docs/desktop.md section 15.4): the sample's day is
// played, and each thing that happens is said once, politely, in the words of the screen and the
// language of the window. Nothing else speaks.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import * as day from "./events.ts";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

/** Writes down every text a live region gets from now on, and how it is said. */
const listen = (page) =>
  page.evaluate(() => {
    const live = "[aria-live=polite], [aria-live=assertive], [role=alert], [role=status]";
    window.heard = [];
    const last = new Map();
    const hear = () => {
      for (const region of document.querySelectorAll(live)) {
        const text = region.textContent.trim().replace(/\s+/g, " ");
        if (last.get(region) === text) continue;
        last.set(region, text);
        const isAlert = region.matches("[role=alert], [aria-live=assertive]");
        if (text !== "") window.heard.push(isAlert ? `ALERT ${text}` : text);
      }
    };
    for (const region of document.querySelectorAll(live))
      last.set(region, region.textContent.trim().replace(/\s+/g, " "));
    new MutationObserver(hear).observe(document.body, {
      ...{ subtree: true, childList: true, characterData: true, attributes: true },
    });
  });
/** One sentence is said after the other, 1.2 s each. Nothing more comes once none waits. */
const heard = async (page, count) => {
  const end = Date.now() + 1300 * count + 700;
  while (Date.now() < end && (await page.evaluate(() => window.heard.length)) < count)
    await page.waitForTimeout(50);
  await page.waitForTimeout(1300);
  return page.evaluate(() => window.heard);
};

async function hears(address, language, act, count, open = {}) {
  const view = await harness.open({ address, language, ...open });
  try {
    await listen(view.page);
    await act(view);
    const all = await heard(view.page, count);
    assert.deepEqual(view.problems, []);
    return all;
  } finally {
    await view.close();
  }
}

const WORDS = {
  en: {
    asks: "Claude Code asks: Run the tests?",
    title: "Run the tests?",
    ended: /Install date-fns\?/,
    answered: "Allowed in Claude Code",
    gone: "The conversation ended",
    finished: "Finished: Shorten the examples",
    plan: /^The plan is finished: ./,
    away: "Reconnecting…",
    back: /connected|back/i,
    over: /Claude Code.*ended/,
  },
  ko: {
    asks: "Claude Code의 요청: 검사를 실행할까요?",
    title: "검사를 실행할까요?",
    ended: /date-fns를 설치할까요\?/,
    answered: "Claude Code에서 허용함",
    gone: "대화가 종료됨",
    finished: "완료: 예제 줄이기",
    plan: /^계획이 완료되었습니다: ./,
    away: /다시 연결/,
    back: /연결됨|연결되/,
    over: /Claude Code.*(끝|종료)/,
  },
};
const isDoing = (step) => step.state === "doing";

for (const [address, language] of [
  ["lite:ask", "en"],
  ["pro:ask", "ko"],
]) {
  const words = WORDS[language];
  const one = (all, wanted) => {
    assert.equal(all.length, 1, `heard ${JSON.stringify(all)}`);
    if (wanted instanceof RegExp) assert.match(all[0], wanted);
    else assert.equal(all[0], wanted);
  };

  describe(`what is said in ${address}, ${language}`, { concurrency: 4 }, () => {
    test("a new request", async () =>
      one(
        await hears(address, language, (view) => day.bringRequests(view, [words.title]), 1),
        words.asks,
      ));

    test("an answer in the agent itself, with what was answered", async () => {
      const act = (view) => day.endRequests(view, [day.INSTALL], words.answered);
      const [said, ...more] = await hears(address, language, act, 1);
      assert.deepEqual(more, []);
      assert.ok(said?.includes(words.answered), `heard ${said}`);
      // `Allowed in Claude Code` of which request? The card is gone when it is said.
      assert.match(said, words.ended);
    });

    test("a request that ended with its conversation, and which one", async () => {
      const act = (view) =>
        day.endRequests(view, [day.INSTALL], words.gone, { how: "gone", by: "agent" });
      const [said, ...more] = await hears(address, language, act, 1);
      assert.deepEqual(more, []);
      assert.match(String(said), words.ended);
    });

    test("an answer from the window", async () => {
      const act = async (view) => {
        await view.answer("approval.decide", { result: { ok: true } });
        const allow = view.page.getByRole("button", { name: /^(Allow once|이번만 허용)/ });
        await allow.focus();
        await view.page.keyboard.press("Enter");
        const window = { how: "allowed", by: "window" };
        await day.endRequests(view, [day.INSTALL], words.answered, window);
        await view.page.waitForTimeout(100);
        await day.forgetRequests(view, [day.INSTALL]);
      };
      const all = await hears(address, language, act, 1);
      assert.equal(all.length, 1, `heard ${JSON.stringify(all)}`);
      assert.ok(all[0].includes(words.answered), all[0]);
    });

    test("three requests that come together, each of them", async () => {
      const titles = ["Alpha?", "Beta?", "Gamma?"];
      const all = await hears(address, language, (view) => day.bringRequests(view, titles), 3);
      assert.equal(all.length, 3, `heard ${JSON.stringify(all)}`);
      titles.forEach((title, i) => assert.ok(all[i].includes(title), all[i]));
    });

    test("two requests that ended together in the same way, each of them", async () => {
      const act = (view) => day.endRequests(view, [day.INSTALL, day.WHICH], words.answered);
      const all = await hears(address, language, act, 2);
      assert.equal(all.length, 2, `heard ${JSON.stringify(all)}`);
    });

    test("the host that is lost, and that it is back", async () => {
      const act = async (view) => {
        await view.send({ type: "host", host: { state: "away" } });
        await view.page.waitForTimeout(1500);
        await view.send({ type: "host", host: { state: "ready", version: "1.0.0" } });
      };
      const [lost, back, ...more] = await hears(address, language, act, 2);
      assert.match(String(lost), new RegExp(words.away));
      assert.match(String(back), words.back);
      assert.deepEqual(more, []);
    });

    test("a conversation that ended", async () => {
      const act = async (view) => {
        const call = (await day.callsOf(view)).find(
          ({ agent, origin }) => agent === "claude-code" && origin === "called",
        );
        await day.endCall(view, call.id, "closed");
      };
      one(await hears(address, language, act, 1), words.over);
    });
  });
}

for (const language of ["en", "ko"]) {
  const words = WORDS[language];
  describe(`what is said of a plan in Lite, ${language}`, { concurrency: 4 }, () => {
    test("a finished step", async () => {
      const act = (view) =>
        day.changeSteps(view, (step) =>
          isDoing(step) && words.finished.endsWith(step.name)
            ? { ...step, state: "done", progress: 1 }
            : step,
        );
      assert.deepEqual(await hears("lite:ask", language, act, 1), [words.finished]);
    });

    test("two finished steps with one name, both", async () => {
      const act = (view) =>
        day.changeSteps(view, (step) =>
          step.state === "done" ? step : { ...step, name: "Read the dates", state: "done" },
        );
      const open = {
        change: ({ plans }) => {
          for (const plan of Object.values(plans)) if (plan) plan.steps = plan.steps.slice(-2);
        },
      };
      const all = await hears("lite:ask", language, act, 2, open);
      const steps = all.filter((one) => one.includes("Read the dates"));
      assert.equal(steps.length, 2, `heard ${JSON.stringify(all)}`);
    });

    test("a finished plan", async () => {
      const act = (view) =>
        day.changeSteps(view, (step) => ({ ...step, state: "done" }), {
          percent: { value: 100, total: 100, was: null },
        });
      const open = {
        change: ({ plans }) => {
          for (const plan of Object.values(plans))
            plan?.steps.forEach((step, i) => (step.state = i > 0 ? "done" : "doing"));
        },
      };
      const all = await hears("lite:ask", language, act, 2, open);
      assert.ok(
        all.some((one) => words.plan.test(one)),
        `heard ${JSON.stringify(all)}`,
      );
    });

    test("nothing of a percentage, of what a step does now and of the clock", async () => {
      const act = async (view) => {
        for (const value of [55, 56, 57])
          await day.changeSteps(
            view,
            (step) => (isDoing(step) ? { ...step, now: `${value}` } : step),
            {
              percent: { value, total: 100, was: null },
            },
          );
        const later = await view.page.evaluate(() => Date.now() + 180_000);
        await view.page.clock.setFixedTime(later);
        await view.put({});
      };
      assert.deepEqual(await hears("lite:ask", language, act, 0), []);
    });
  });
}

describe("role=alert stands only where a press was refused", { concurrency: 4 }, () => {
  test("an answer the host refused is said at once", async () => {
    const act = async (view) => {
      const error = { kind: "refused", message: "This request is over." };
      await view.answer("approval.decide", { error });
      await view.page.getByRole("button", { name: /^Allow once/ }).focus();
      await view.page.keyboard.press("Enter");
    };
    assert.deepEqual(await hears("lite:ask", "en", act, 1), ["ALERT This request is over."]);
  });

  test("a map that could not be read is no alert: nobody pressed for it", async () => {
    const error = { kind: "internal", message: "It could not be read." };
    const answers = { "flow.status": { error }, "flow.graph": { error } };
    const view = await harness.open({ address: "pro:ask", answers });
    try {
      const { page } = view;
      await page.getByText("It could not be read.").first().waitFor();
      const alerts = page.locator("[role=alert]").filter({ hasText: "It could not be read." });
      assert.equal(await alerts.count(), 0);
    } finally {
      await view.close();
    }
  });
});
