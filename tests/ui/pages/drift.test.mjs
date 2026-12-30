// Why the end moved in the timeline of Pro (docs/canvas-timeline.md sections 4 and 13, SPEC.md 8.12),
// in the scenes of the reference. The moves are those of ui/scene/reference.test.ts.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { time } from "../story/engine.ts";
import { areApart, AT_ONCE, boxesOf, button, isWhole, LOOKS, textsOf, withView } from "./page.mjs";

let harness;
before(async () => (harness = await openHarness()));
after(() => harness.close());

const drift = (options, run) => withView(harness, { scene: "pro-drift", ...options }, run);
const CAUSES = [
  "늦게 시작날짜 순서 읽기, 1분",
  "앞당겨짐날짜 순서 읽기, 5분",
  "늦게 시작느린 곳 찾기, 16분",
  "늦게 시작5년 치로 속도 재기, 1분",
  "예상보다 길어짐5년 치로 속도 재기, 1분",
  "계획 변경표를 한 번에 출력, 3분",
];
const turns = (view) => view.page.locator(".tl-drift-turn").count();

describe("why the end moved", { concurrency: AT_ONCE }, () => {
  for (const { language, theme } of LOOKS)
    test(`is whole in ${language}, ${theme}`, () => drift({ language, theme }, isWhole));

  for (const [width, height] of [
    [480, 900],
    [360, 700],
    [760, 700],
    [996, 700],
  ])
    test(`is whole in a window of ${width}`, () =>
      drift({ language: "en", size: { width, height } }, isWhole));

  test("has a circle for the first plan and one for each move, with its cause", () =>
    drift({}, async (view) => {
      assert.deepEqual(await textsOf(view, ".tl-drift-title"), [
        "예상 종료가 14:39에서 14:56이 된 이유",
      ]);
      assert.equal(await turns(view), CAUSES.length + 1);
      assert.deepEqual(await textsOf(view, ".tl-drift-text"), [
        "처음 계획단계 14개, 14:39",
        ...CAUSES,
        "내 답 대기요청 2개, 3분",
      ]);
      areApart(await boxesOf(view, ":is(.tl-drift-text, .tl-drift-asked)"));
      // All of them have a place, so there is no list below.
      assert.equal(await view.page.locator(".tl-drift-list").count(), 0);
    }));

  test("sums what each cause took", () =>
    drift({}, async (view) => {
      assert.deepEqual(await textsOf(view, ".tl-sums > div"), [
        "내 답 대기 시간3분예상 종료는 그대로",
        ...["늦게 시작18분", "예상보다 길어짐1분", "추가된 일3분", "앞당겨짐5분"],
      ]);
      assert.equal(await view.page.locator(".tl-drift-asked").count(), 1);
      assert.match(await view.page.locator(".tl-drift-sums > p").textContent(), /^추정은/);
    }));

  test("lists every cause in a narrow window", () =>
    drift({ size: { width: 480, height: 900 } }, async (view) => {
      assert.deepEqual(await textsOf(view, ".tl-drift-list li p"), CAUSES);
      assert.ok((await view.page.locator(".tl-drift-text").count()) < CAUSES.length + 2);
      areApart(await boxesOf(view, ":is(.tl-drift-text, .tl-drift-asked)"));
    }));

  test("shows an earlier moment without what came later", () =>
    drift({ shown: { at: time(28) } }, async (view) => {
      assert.equal(await turns(view), 4);
      assert.deepEqual(await textsOf(view, ".tl-drift-title"), [
        "예상 종료가 14:39에서 14:51이 된 이유",
      ]);
      assert.equal(await view.page.locator(".tl-drift-asked").count(), 0);
      const times = await textsOf(view, ".tl-scale-ruler span");
      assert.ok(times.at(-1) <= "14:20", times.join());
      assert.match(await view.page.locator(".tl-foot").textContent(), /14:18로 되감음/);
      await isWhole(view);
      await button(view, "지금으로").click();
      await view.page.locator(".tl-drift-asked").waitFor();
    }));

  test("says that there is no end where the line breaks off", () =>
    drift({ scene: "pro-ended", shown: { page: "drift" } }, async (view) => {
      assert.deepEqual(await textsOf(view, ".tl-drift-title"), ["예상 종료를 알 수 없음"]);
      const texts = await textsOf(view, ".tl-drift-text");
      assert.ok(
        texts.includes("예상 종료를 알 수 없음예산 검사, 14:52에 중지됨"),
        texts.join("\n"),
      );
      await isWhole(view);
      // A narrow window lists it with the causes.
      await view.page.setViewportSize({ width: 480, height: 900 });
      await view.page.locator(".tl-drift-list").waitFor();
      assert.deepEqual(await textsOf(view, ".tl-drift-list li p"), [
        ...CAUSES,
        "예상 종료를 알 수 없음예산 검사, 14:52에 중지됨",
      ]);
      await isWhole(view);
    }));

  test("keeps the last state while the host is away", () =>
    drift({}, async (view) => {
      await view.page.locator(".tl-drift-asked").waitFor();
      await view.send({ type: "host", host: { state: "away" } });
      await view.page.getByText("이후 응답 없음").waitFor();
      assert.equal(await turns(view), CAUSES.length + 1);
      await isWhole(view);
    }));

  test("the way back leaves the view", () =>
    drift({}, async (view) => {
      await button(view, "워크벤치로").click();
      await view.page.locator(".tl-drift").waitFor({ state: "detached" });
    }));
});
