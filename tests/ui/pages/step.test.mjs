// A step in time in the timeline of Pro (docs/canvas-timeline.md section 13, SPEC.md 8.6), in the
// scenes of the reference.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { time } from "../story/engine.ts";
import {
  areApart,
  AT_ONCE,
  boxesOf,
  button,
  choose,
  chosen,
  isWhole,
  LOOKS,
  textsOf,
  withView,
} from "./page.mjs";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const step = (options, run) => withView(harness, { scene: "pro-step", ...options }, run);
const MESSAGE = "메시지";

describe("the view of a step", { concurrency: AT_ONCE }, () => {
  for (const { language, theme } of LOOKS)
    test(`is whole in ${language}, ${theme}`, () => step({ language, theme }, isWhole));

  for (const [width, height] of [
    [480, 900],
    [360, 700],
    [760, 700],
    [996, 700],
  ])
    test(`is whole in a window of ${width}`, () =>
      step({ language: "en", size: { width, height } }, isWhole));

  test("has the files, the checks and the words of the step", () =>
    step({}, async (view) => {
      assert.deepEqual(await textsOf(view, ".tl-step-name :is(h2, b, p > span:not(.kit-ags))"), [
        ...["CSV 가져오기", "날짜 순서 읽기", "Claude", "13:52부터 14:28까지 36분"],
      ]);
      assert.deepEqual(await textsOf(view, ".tl-sums dd"), ["3개", "+18 −5", "2번, 마지막 통과"]);
      assert.deepEqual(await textsOf(view, ".tl-step-row"), [
        ...["읽은 파일", "변경된 파일", "테스트", "Claude의 메시지"],
      ]);
      assert.deepEqual(await textsOf(view, "div.tl-touched"), [
        ...["csv.mjs", "csv.test.mjs", "dates.mjs"],
      ]);
      const changed = view.page.locator("button.tl-touched");
      assert.deepEqual(
        await changed.evaluateAll((all) => all.map((one) => one.getAttribute("aria-label"))),
        [
          ...["src/io/csv.mjs +4 −1", "src/core/dates.mjs +5"],
          ...["test/csv.test.mjs +5", "src/io/csv.mjs +4 −4"],
        ],
      );
      assert.deepEqual(await textsOf(view, ".tl-check"), ["52/53", "53/53"]);
      assert.deepEqual(await textsOf(view, ".tl-check-failed"), ["52/53"]);
      const said = await textsOf(view, ".tl-said p");
      assert.equal(said.length, 2);
      assert.match(said[0], /^“미국 은행 파일이 많아서/);
      assert.deepEqual(await textsOf(view, ".tl-said footer"), [
        "에이전트 메시지",
        "에이전트 메시지",
      ]);
      // The clip and what stands below it have one scale.
      const [clip] = await boxesOf(view, ".tl-step-clip");
      const [file] = await boxesOf(view, "div.tl-touched");
      assert.equal(clip.left, file.left);
      assert.equal(await view.page.locator(".tl-did-failed").count(), 1);
      assert.match(await view.page.locator(".tl-foot").textContent(), /대화 연결됨/);
    }));

  test("opens a file that was changed in the workbench", () =>
    step({ shown: { wide: true } }, async (view) => {
      await button(view, "src/core/dates.mjs +5").click();
      assert.deepEqual(await chosen(view, "page", "tab", "file", "wide"), [
        ...[null, "time", "src/core/dates.mjs", false],
      ]);
      assert.equal(await view.page.locator(".tl-step").count(), 0);
    }));

  test("the way back leaves the view", () =>
    step({}, async (view) => {
      await view.page.locator(".tl-step-back").click();
      assert.deepEqual(await chosen(view, "page", "step"), [null, "c2"]);
    }));
});

describe("the way to its conversation", { concurrency: AT_ONCE }, () => {
  /** The conversation the tab is about, once the workbench is back. */
  const talkOf = async (view) => {
    const field = view.page.locator(".tl-right .tl-talk [data-say]");
    await field.waitFor({ state: "attached" });
    assert.ok(await view.page.locator(".tl-right .tl-talk").isVisible());
    assert.deepEqual(await chosen(view, "page", "right"), [null, "talk"]);
    return field.getAttribute("data-say");
  };

  test("leads to a conversation that was called, and copies nothing", () =>
    step({ shown: { step: "b2" } }, async (view) => {
      // It lives, so there is nothing to go on with.
      assert.equal(await view.page.locator(".tl-step-ways [data-say-controls]").count(), 0);
      await button(view, MESSAGE).click();
      assert.equal(await talkOf(view), "claude-code/t1");
      assert.deepEqual(await view.acts("copy"), []);
      assert.deepEqual(await view.calls("session.send"), []);
    }));

  test("leads to work that was started in the app, and sends nothing by itself", () =>
    step({ answers: { "session.send": { result: {} } } }, async (view) => {
      await button(view, MESSAGE).click();
      assert.equal(await talkOf(view), "claude-code/t4");
      assert.deepEqual(await view.calls("session.send"), []);
      assert.deepEqual(await view.acts("copy"), []);
    }));

  test("a stopped step says so, and has what goes on with its conversation", () =>
    step({ scene: "pro-ended", shown: { page: "step", step: "b5" } }, async (view) => {
      assert.deepEqual(await textsOf(view, ".tl-step-name p:last-child > span:last-child"), [
        "14:47부터, 14:52에 중지됨",
      ]);
      const controls = view.page.locator(".tl-step-ways [data-say-controls]");
      assert.equal(await controls.getAttribute("data-say-controls"), "claude-code/t1");
      await isWhole(view);
      await button(view, MESSAGE).click();
      assert.equal(await talkOf(view), "claude-code/t1");
      assert.deepEqual(await view.acts("copy"), []);
    }));

  test("is there while the host is away too, and the last state stays", () =>
    step({}, async (view) => {
      await view.page.locator("button.tl-touched").first().waitFor();
      await view.send({ type: "host", host: { state: "away" } });
      await view.page.getByText("이후 응답 없음").waitFor();
      assert.equal(await view.page.locator("button.tl-touched").count(), 4);
      assert.deepEqual(await textsOf(view, ".tl-check"), ["52/53", "53/53"]);
      // What was said can be read, and nothing is sent.
      await button(view, MESSAGE).click();
      assert.equal(await talkOf(view), "claude-code/t4");
      assert.deepEqual(await view.calls("session.send"), []);
    }));

  test("leads back to now from an earlier moment", () =>
    step({}, async (view) => {
      await choose(view, { at: time(30) });
      await view.page.locator(".tl-step-ways").waitFor();
      assert.equal(await view.page.locator("[data-say-controls]").count(), 0);
      await button(view, MESSAGE).click();
      assert.equal(await talkOf(view), "claude-code/t4");
      assert.deepEqual(await chosen(view, "at", "playing", "from"), [null, false, null]);
    }));
});

describe("an earlier moment", { concurrency: AT_ONCE }, () => {
  test("says of a check that still runs that it runs", () =>
    step({ shown: { at: time(27.5) } }, async (view) => {
      assert.deepEqual(await textsOf(view, ".tl-check"), ["테스트 중"]);
      const isCut = (one) => one.scrollWidth > one.clientWidth;
      assert.equal(await view.page.locator(".tl-check").evaluate(isCut), false);
      assert.equal(await view.page.locator(":is(.tl-check-failed, .tl-did-failed)").count(), 0);
    }));

  test("shows the step as it was then, and nothing later", () =>
    step({ shown: { at: time(28) } }, async (view) => {
      // At 14:18 its first check had failed.
      assert.deepEqual(await textsOf(view, ".tl-check"), ["52/53"]);
      assert.equal(await view.page.locator(".tl-check-failed").count(), 1);
      assert.deepEqual(await textsOf(view, ".tl-sums dd"), ["3개", "+14 −1", "1번, 마지막 실패"]);
      assert.equal(await view.page.locator("button.tl-touched").count(), 3);
      assert.equal((await textsOf(view, ".tl-said p")).length, 1);
      assert.match(await view.page.locator(".tl-step-name").textContent(), /13:52부터 26분째/);
      const times = await textsOf(view, ".tl-scale-ruler span");
      assert.ok(times.at(-1) <= "14:20", times.join());
      assert.match(await view.page.locator(".tl-foot").textContent(), /14:18로 되감음/);
      await isWhole(view);
      await button(view, "지금으로").click();
      assert.deepEqual(await chosen(view, "at"), [null]);
      assert.deepEqual(await textsOf(view, ".tl-check"), ["52/53", "53/53"]);
    }));

  test("says in one line that a step had not begun", () =>
    step({ shown: { at: time(28), step: "b3" } }, async (view) => {
      assert.deepEqual(await textsOf(view, ".tl-gone"), ["아직 시작하지 않은 단계입니다"]);
      await choose(view, { step: null });
      assert.deepEqual(await textsOf(view, ".tl-gone"), ["고른 단계가 없습니다"]);
    }));
});

describe("what a step can have", { concurrency: AT_ONCE }, () => {
  /** An event of the story with other values. */
  const event = (id, call, kind, from, to, more = {}) => ({
    ...{ id, call, kind, at: time(from), until: time(to), actor: call.split("/")[0] },
    ...{ subagent: null, ok: true, files: [], created: [], deleted: [], lines: null, tests: null },
    ...{ text: { code: "summary.text", args: { text: "x" }, text: "x" }, prompt: null, ...more },
  });

  test("the first test that failed in its newest check, in the words of its runner", () => {
    const tests = [
      {
        path: "test/csv.test.mjs",
        title: null,
        lines: ["expected  2026-03-04", "got  2026-03-03"],
      },
      { path: "test/other.test.mjs", title: null, lines: ["expected 1"] },
    ];
    const answers = { "check.failed": { result: { event: 45, at: time(29), tests } } };
    return step({ answers, shown: { at: time(30) } }, async (view) => {
      assert.deepEqual(await textsOf(view, ".tl-check"), ["52/53"]);
      const failed = view.page.locator(".tl-step-failed");
      await failed.waitFor();
      assert.equal(
        (await failed.textContent()).replaceAll("\u00a0", " "),
        "csv.test.mjs  expected 2026-03-04  got 2026-03-03",
      );
      await isWhole(view);
      // At the end its newest check is another one, which passed.
      await choose(view, { at: null });
      await failed.waitFor({ state: "detached" });
    });
  });

  test("a row of clips for each of several conversations", () =>
    step({ scene: "pro-now", shown: { page: "step", step: "c3" } }, async (view) => {
      assert.equal(await view.page.locator(".tl-step-wait-open").count(), 1);
      await view.happen([
        event(9001, "claude-code/t4", "read", 40.2, 40.6, {
          files: ["src/io/csv.mjs"],
          step: "c3",
        }),
      ]);
      await view.page.locator(".tl-step-who").first().waitFor();
      assert.deepEqual(await textsOf(view, ".tl-step-who"), ["Codex", "Claude"]);
      areApart(await boxesOf(view, ".tl-step-clip"));
      await isWhole(view);
    }));

  test("files that were changed at the same time below each other", () =>
    step({}, async (view) => {
      const files = ["src/a.mjs", "src/b.mjs", "src/c.mjs", "src/d.mjs"];
      await view.happen([
        event(9001, "claude-code/t4", "edit", 14, 16, { files, step: "c2" }),
        event(9002, "claude-code/t4", "message", 12.4, 12.4, { ok: null, step: "c2" }),
      ]);
      await button(view, "src/d.mjs").waitFor();
      areApart(await boxesOf(view, ".tl-touched"));
      areApart(await boxesOf(view, ".tl-said"));
      // The rows below stand lower, so nothing of one row lies in another.
      areApart([
        ...(await boxesOf(view, ".tl-touched")),
        ...(await boxesOf(view, ".tl-check")),
        ...(await boxesOf(view, ".tl-said")),
      ]);
    }));

  test("no check and no file", () =>
    step({ scene: "pro-now", shown: { page: "step", step: "b3" } }, async (view) => {
      assert.deepEqual(await textsOf(view, ".tl-sums dd"), ["0개", "없음", "없음"]);
      assert.deepEqual(await textsOf(view, ".tl-step-none"), [
        "이 단계에서는 테스트를 실행하지 않았습니다",
      ]);
      await isWhole(view);
    }));
});
