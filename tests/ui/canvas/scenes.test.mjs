// The scenes of the reference on the canvas at 100 % (docs/canvas-timeline.md section 12): each opens
// without an error, no text is cut or covered, and each says what its moment is.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { measure, measureControls } from "../measure.ts";
import { block, holdCursors, PROJECT, settled, TALL, windows } from "./window.mjs";

const inWindow = windows();
const OWN = { within: ".cv" };
/** A dropped step is dimmed on purpose, and so is everything while the host is away. */
// While the host is away the plan has no colour and nothing can be answered.
const quiet = (scene) => (scene === "lite-offline" ? ".cv-moves *, :disabled" : ".cv-dropped *");

/** What the large percentage says, the plan and the end, and what the pill of the conversation says. */
const SCENES = {
  "lite-now": {
    ko: ["54% 추정 단계 15개 중 6개 완료", "14:24에 변경됨, 단계 15개", "14:52쯤 종료 추정"],
    en: [
      "54% Estimate 6 of 15 steps done",
      "Changed 14:24, 15 steps",
      "Ends around 14:52 Estimate",
    ],
  },
  "lite-work": {
    ko: ["22% 추정 단계 14개 중 1개 완료", "13:50 시작, 단계 14개"],
    en: ["22% Estimate 1 of 14 steps done", "Started 13:50, 14 steps"],
  },
  "lite-call": {
    ko: ["0% 추정 아직 시작하지 않음", "13:50 도착, 단계 14개"],
    en: ["0% Estimate Not started", "Arrived 13:50, 14 steps"],
  },
  "lite-change": {
    ko: ["75% 추정 79%에서 내려감", "14:38에 변경됨, 단계 16개"],
    en: ["75% Estimate Down from 79%", "Changed 14:38, 16 steps"],
  },
  "lite-end": {
    ko: ["100% 완료 14:57에 main에 적용", "13:50 시작, 단계 16개", "14:57에 main에 적용"],
    en: [
      "100% Done Applied to main at 14:57",
      "Started 13:50, 16 steps",
      "Applied to main at 14:57",
    ],
  },
  "lite-ended": {
    ko: ["95% 추정 단계 16개 중 13개 완료", "14:38에 변경됨, 단계 16개", "예상 종료를 알 수 없음"],
    en: ["95% Estimate 13 of 16 steps done", "Changed 14:38, 16 steps", "End time unknown"],
  },
  "lite-offline": {
    ko: ["54% 추정 14:31에 받은 값", "14:24에 변경됨, 단계 15개"],
    en: ["54% Estimate As of 14:31", "Changed 14:24, 15 steps"],
  },
};
const said = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();

for (const [language, theme] of [
  ...[
    ["ko", "light"],
    ["en", "dark"],
  ],
  ...[
    ["en", "light"],
    ["ko", "dark"],
  ],
])
  describe(`${language}, ${theme}`, { concurrency: 5 }, () => {
    for (const [scene, texts] of Object.entries(SCENES))
      test(scene, () =>
        inWindow({ scene, language, theme, size: TALL }, async (view, page) => {
          await page.locator(".cv-end").waitFor();
          await settled(view);
          const [percent, plan, end] = texts[language];
          assert.equal((await said(page.locator(".cv-percent"))).replace(" %", "%"), percent);
          assert.equal(await said(page.locator(".cv-plan .cv-line")), plan);
          if (end) assert.equal(await said(page.locator(".cv-end .cv-line")), end);
          await holdCursors(page);
          assert.deepEqual(await measure(page, { ...OWN, quiet: quiet(scene) }), []);
          assert.deepEqual(view.problems, []);
        }),
      );

    test("lite-before", () =>
      inWindow({ scene: "lite-before", language, theme }, async (view, page) => {
        await page.locator(".cv-empty").waitFor();
        await settled(view);
        assert.equal(await page.locator(".cv-empty li").count(), 2);
        assert.equal(await page.locator(".cv-percent, .cv-pill").count(), 0);
        assert.deepEqual(await measure(page, OWN), []);
        assert.deepEqual(view.problems, []);
      }));
  });

describe("what a person can press", { concurrency: 4 }, () => {
  for (const scene of ["lite-now", "lite-change", "lite-before"])
    test(`${scene}: each has a name and a focus that is seen`, () =>
      inWindow({ scene, size: TALL }, async (view, page) => {
        await page.locator(".cv-end, .cv-empty").waitFor();
        await settled(view);
        assert.deepEqual(await measureControls(page, OWN), []);
      }));
});

describe("a moment", { concurrency: 4 }, () => {
  test("two requests wait, and each block says which and for how long", () =>
    inWindow({ scene: "lite-now", size: TALL }, async (view, page) => {
      await settled(view);
      assert.match(await said(block(page, "b3")), /Install request Waiting 2 min 1$/);
      assert.match(await said(block(page, "c3")), /03\/04\/2026 April 3 March 4 Waiting 1 min 2$/);
      // One cursor for each conversation, and none where two answers are asked about.
      const names = await page.locator(".cv-cursor span").allInnerTexts();
      assert.deepEqual(names.map((name) => name.trim()).sort(), ["Claude", "Codex", "Cursor"]);
    }));

  test("a step that is being done shows the lines it changed last, a finished one does not", () =>
    inWindow({ scene: "lite-now", size: TALL }, async (view, page) => {
      const lines = block(page, "d1").locator(".cv-code-line");
      await lines.first().waitFor();
      await settled(view);
      const texts = await lines.allInnerTexts();
      assert.ok(texts.length > 0 && texts.length <= 3);
      assert.equal(await block(page, "b1").locator(".cv-code").count(), 0);
      // What is not on the screen or has no room for it is not asked for.
      const asked = await view.calls("changes.file");
      assert.ok(asked.length > 0);
      for (const { workspace } of asked) assert.equal(workspace, PROJECT);
    }));

  test("the lines of a step below the window are asked for once it is seen", () =>
    inWindow({ scene: "lite-now", size: { width: 1440, height: 380 } }, async (view, page) => {
      await page.locator(".cv-end").waitFor();
      await settled(view);
      const tasks = async () =>
        (await view.calls("changes.file")).map(({ scope }) => scope.task).join(" ");
      assert.doesNotMatch(await tasks(), /step:s3/);
      await page.mouse.move(600, 200);
      await page.mouse.wheel(0, 300);
      await block(page, "s3").locator(".cv-code-line").first().waitFor();
      assert.match(await tasks(), /step:s3/);
    }));

  test("a test that failed is shown until a check passes", () =>
    inWindow(
      {
        scene: "lite-now",
        size: TALL,
        answers: {
          "check.failed": {
            result: {
              ...{ event: 9000, at: 0 },
              tests: [{ path: "a.test.mjs", title: "adds up", lines: ["  expected 1", "  got 2"] }],
            },
          },
        },
      },
      async (view, page) => {
        await settled(view);
        const now = await page.evaluate(() => Date.now());
        const check = (id, ok) => ({
          ...{ id, kind: "check", at: now, until: now, call: "cursor/t5", actor: "cursor" },
          ...{ subagent: null, ok, text: { code: "x", args: {}, text: "npm test" }, files: [] },
          ...{ lines: null, tests: null, step: "d1", prompt: null },
        });
        await view.happen([check(9000, false)]);
        const failed = block(page, "d1").locator(".cv-code-failed");
        await failed.waitFor();
        assert.equal(await said(failed), "adds up expected 1 got 2");
        await view.happen([check(9001, true)]);
        await failed.waitFor({ state: "detached" });
        await block(page, "d1").locator(".cv-code-lines").waitFor();
      },
    ));

  test("the conversation that is followed: how to go on once all have ended", () =>
    inWindow(
      {
        scene: "lite-ended",
        change: (sample) => {
          for (const call of sample.state.calls)
            if (call.project === PROJECT) {
              call.state = "ended";
              call.ended ??= { at: sample.now - 600_000, how: "closed" };
            }
        },
      },
      async (view, page) => {
        const pill = page.locator(".cv-follow");
        assert.match(
          await said(pill),
          /^Claude Code chat ended at 14:52 Go on here Message Ctrl L$/,
        );
        await pill.getByRole("button", { name: "Go on here" }).click();
        const [{ session }] = await view.calls("session.resume");
        assert.equal(session, 1);
        assert.deepEqual(await view.acts("copy"), []);
        assert.equal(await page.locator(".cv-cursor").count(), 0);
      },
    ));

  test("a window without a project, as after a new installation, says how to call", () =>
    inWindow(
      {
        address: "lite:start",
        settings: { screens: { lite: "canvas", pro: "timeline" } },
        // The sample of the drafts has requests of projects it does not list there.
        change: (sample) => void (sample.state.requests = []),
      },
      async (view, page) => {
        await page.locator(".cv-empty").waitFor();
        await settled(view);
        assert.deepEqual(await page.locator(".cv-empty li").allInnerTexts(), [
          ...["Claude Code\n/lemon app", "Codex\n$lemon app"],
        ]);
        assert.equal(await page.locator(".cv-percent, .cv-pill").count(), 0);
        assert.deepEqual(await measure(page, OWN), []);
        assert.deepEqual(await measureControls(page, OWN), []);
        assert.deepEqual(view.problems, []);
      },
    ));

  test("no agent is connected: the board leads to the settings", () =>
    inWindow(
      {
        scene: "lite-before",
        change: (sample) => sample.agents.forEach((one) => (one.connected = "no")),
      },
      async (_view, page) => {
        await page.getByText("No agents connected").waitFor();
        await page.getByRole("button", { name: "Connect in Settings" }).click();
        await page.getByRole("dialog").waitFor();
      },
    ));
});
