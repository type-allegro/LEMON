// A change of the plan on the map (docs/desktop.md 11.2, 11.6 and 11.7): nothing jumps, the panel and
// the map move together, a second change goes on from the middle of the first, and with reduced motion
// everything stands at once.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { slowScreen } from "../pace.ts";
import {
  MINUTE,
  PROJECT,
  alter,
  block,
  film,
  goTo,
  momentOf,
  moving,
  places,
  rest,
  stepOf,
  timed,
  windows,
} from "./window.mjs";

const inWindow = windows();
/** A movement takes this long (11.6), and the last picture of it comes a little later. */
const MOVE = 240;
const LATE = 60;
const ease = (ms) => 1 - (1 - Math.min(1, Math.max(0, ms / MOVE))) ** 3;
/** The pictures of a movement are counted and timed where the screen keeps its pace. */
const moved = (name, round) => timed(name, round, slowScreen);
const waiting = (page) => page.locator(".lite-waiting").first().waitFor();
const xOf = (id) => (picture) => picture.blocks[id]?.x;

/**
 * No picture is further from the one before than the fastest moment of a movement goes in that time.
 * It begins with three times its middle speed.
 */
function assertSmooth(pictures, valueOf, what) {
  const { values, times } = moving(pictures, valueOf);
  const way = Math.max(...values) - Math.min(...values);
  for (let i = 1; i < values.length; i++) {
    const passed = times[i] - times[i - 1];
    const most = (3 * way * passed) / MOVE + 1;
    const step = Math.abs(values[i] - values[i - 1]);
    assert.ok(step <= most, `${what}: ${step} px in ${passed} ms, of ${way} px`);
  }
  return { values, way };
}

describe("a change", { concurrency: 3 }, () => {
  moved("a request: the panel slides in, the map makes room in the same movement", () =>
    inWindow({ address: "lite:run", motion: true, frames: true }, async (view, page) => {
      await rest(page);
      const before = await places(page);
      const stop = await film(page);
      await goTo(view, "lite:ask");
      await waiting(page);
      await rest(page);
      const pictures = await stop();
      const after = await places(page);

      const goal = moving(pictures, xOf("a4"));
      assert.equal(goal.values[0], before.a4.x);
      assert.equal(goal.values.at(-1), after.a4.x);
      assert.ok(goal.values.length > 6, `${goal.values.length} pictures`);
      assert.ok(goal.took <= MOVE + LATE, `${goal.took} ms`);
      const panel = moving(pictures, (picture) => picture.panel ?? 1440);
      assert.equal(panel.values.at(-1), 1080);
      assert.ok(panel.took <= MOVE + LATE, `${panel.took} ms`);
      // The panel is moved by its style, which begins in the picture after the first of the map.
      assert.ok(Math.abs(panel.first - goal.first) <= 1, "they begin together");
      for (const id of Object.keys(before)) {
        assertSmooth(pictures, xOf(id), id);
        assertSmooth(pictures, (picture) => picture.blocks[id]?.y, id);
      }
      // No block is covered at the end.
      for (const [id, { x, width }] of Object.entries(after)) assert.ok(x + width <= 1080, id);
      // The new step comes in where it stands, and not from somewhere else.
      const come = pictures.flatMap(({ blocks: { ax } }) => (ax ? [ax] : []));
      assert.ok(come[0].seen < 0.5, String(come[0].seen));
      assert.equal(come.at(-1).seen, 1);
    }),
  );

  moved("after the last answer the panel goes and the map takes its place", () =>
    inWindow({ address: "lite:ask", motion: true, frames: true }, async (view, page) => {
      await rest(page);
      const before = (await places(page)).a4.x;
      const stop = await film(page);
      await view.put({ requests: [] });
      await page.locator(".lite-panel").waitFor({ state: "detached" });
      await rest(page);
      const pictures = await stop();
      const { took, values } = moving(pictures, xOf("a4"));
      assert.ok(values.at(-1) > before && took <= MOVE + LATE, `${took} ms`);
      assertSmooth(pictures, xOf("a4"), "a4");
    }),
  );

  moved("a second change in the middle of the first goes on from there", () =>
    inWindow({ address: "lite:run", motion: true, frames: true }, async (_view, page) => {
      await rest(page);
      const [first, second] = ["lite:ask", "lite:grow"].map(momentOf).map(({ state, plans }) => ({
        ...{ requests: state.requests, calls: state.calls, plan: plans[PROJECT] },
      }));
      const stop = await film(page);
      const { start, before, told, shown, changed } = await page.evaluate(
        async ({ project, first, second }) => {
          const x = () => document.querySelector('[data-block="a4"]').getBoundingClientRect().x;
          const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
          const put = ({ plan, ...state }) => {
            const { sample, send } = window.harness;
            const seq = sample.state.seq + 1;
            sample.state = { ...sample.state, ...state, seq };
            sample.plans = { ...sample.plans, [project]: plan };
            send({ type: "news", seq });
          };
          const start = x();
          put(first);
          while (x() > start - 5) await frame();
          // The answer of the host and the new map come before the next picture.
          const before = x();
          const told = performance.now();
          put(second);
          while (!document.querySelector('[data-block="cx"]')) await Promise.resolve();
          return { start, before, told, shown: performance.now(), changed: x() };
        },
        { project: PROJECT, first, second },
      );
      await rest(page);
      const pictures = (await stop())
        .filter(({ at }) => at >= told)
        .map(({ at, blocks }) => ({ at, x: blocks.a4.x }));
      const end = pictures.at(-1).x;
      assert.ok(before < start && Math.abs(end - before) > 20, "in the middle, with a way to go");
      assert.equal(changed, before);
      // From there it takes the way of a movement of its own, and no part of the first one's rest. It
      // began at one moment between the news and its first picture, and every picture is of its time.
      const isOnWay = (began) =>
        pictures.every(
          ({ at, x }) => Math.abs(x - before - (end - before) * ease(at - began)) <= 1,
        );
      const moments = Array.from({ length: Math.ceil(shown - told) + 1 }, (_, i) =>
        Math.min(told + i, shown),
      );
      assert.ok(moments.some(isOnWay), JSON.stringify({ before, told, shown, pictures }));
    }),
  );

  moved("a step that went fades where it stood", () =>
    inWindow({ address: "lite:run", motion: true, frames: true }, async (view, page) => {
      await rest(page);
      const { c4 } = await places(page);
      const stop = await film(page);
      await alter(view, (plan) => {
        plan.steps = plan.steps.filter(({ id }) => id !== "c4");
      });
      await block(page, "c4").waitFor({ state: "detached" });
      const last = (await stop()).flatMap(({ blocks }) => (blocks.c4 ? [blocks.c4] : []));
      assert.ok(last.length > 6);
      assert.ok(last.at(-1).seen < 0.3, String(last.at(-1).seen));
      for (const { x } of last) assert.equal(x, c4.x);
    }),
  );

  test("with reduced motion everything stands at once", () =>
    inWindow({ address: "lite:run" }, async (view, page) => {
      await rest(page);
      const stop = await film(page);
      await goTo(view, "lite:ask");
      await waiting(page);
      await rest(page);
      const pictures = await stop();
      for (const id of ["a2", "a4", "c4"])
        assert.equal(moving(pictures, xOf(id)).values.length, 2, id);
      assert.deepEqual(
        [...new Set(pictures.map(({ panel }) => panel))].filter((x) => x !== null),
        [1080],
      );
    }));

  test("the size of the window is followed at once", () =>
    inWindow({ address: "lite:run", motion: true, frames: true }, async (_view, page) => {
      await rest(page);
      const stop = await film(page);
      await page.setViewportSize({ width: 1240, height: 900 });
      await rest(page);
      const { values } = moving(await stop(), xOf("a4"));
      assert.ok(values.length <= 3, String(values));
    }));
});

describe("the work", { concurrency: 3 }, () => {
  /** Nearer, so that the last column is out of sight. */
  const nearer = async (page) => {
    await page.mouse.move(100, 200);
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -120);
    await rest(page);
  };
  const isSeen = async (page, id) => {
    const { x, y, width, height } = (await places(page))[id];
    return x >= 0 && y >= 39 && x + width <= 1440 && y + height <= 900;
  };
  /** Codex goes on with the last step of the last feature. */
  const goesOn = (now) => (plan) => {
    for (const step of plan.steps)
      if (step.state === "doing") Object.assign(step, { state: "done", part: 1, ended: now });
    const next = { state: "doing", started: now, owners: ["codex/bench"], part: 0.1 };
    Object.assign(stepOf(plan, "c4"), next);
  };

  test("the map follows it, but not within 30 seconds after the person moved the map", () =>
    inWindow({ address: "lite:run" }, async (view, page) => {
      const { now } = momentOf("lite:run");
      await nearer(page);
      assert.equal(await isSeen(page, "c4"), false);
      await page.clock.setFixedTime(now + 29_000);
      const before = await places(page);
      await alter(view, goesOn(now));
      await block(page, "c4").and(page.locator(".lite-doing")).waitFor();
      await rest(page);
      assert.equal(await isSeen(page, "c4"), false);
      assert.equal((await places(page)).a1.x, before.a1.x);
      await page.clock.setFixedTime(now + 30_000);
      await alter(view, (plan) => void (stepOf(plan, "c4").now = "Adding the sums"));
      await page.getByText("Adding the sums").waitFor();
      await rest(page);
      assert.equal(await isSeen(page, "c4"), true);
    }));

  test("minutes count by themselves", () =>
    inWindow({ address: "lite:run" }, async (_view, page) => {
      const { now } = momentOf("lite:run");
      const time = block(page, "a2").locator("time");
      const before = parseInt(await time.innerText());
      await page.clock.setFixedTime(now + 2 * MINUTE);
      await page.waitForFunction(
        ([id, text]) => document.querySelector(`[data-block="${id}"] time`).innerText === text,
        ["a2", `${before + 2} min`],
      );
    }));
});

test("the reason of a new step goes after 10 minutes, and that of a dropped one stays", () =>
  inWindow({ address: "lite:grow" }, async (view, page) => {
    const reasons = page.locator(".lite-reason");
    assert.equal(await reasons.count(), 2);
    const { plans, now } = momentOf("lite:grow");
    await page.clock.setFixedTime(stepOf(plans[PROJECT], "cx").reason.at + 10 * MINUTE + 1);
    await page.waitForFunction(() => document.querySelectorAll(".lite-reason").length === 1);
    assert.equal(await block(page, "c4").count(), 1);
    // A later change with a reason of its own takes the place of the dropped one.
    await alter(view, (plan) => {
      const reason = { kind: "added", text: "a later one", at: now + 20 * MINUTE };
      stepOf(plan, "cy").reason = { ...reason, conversation: "codex/bench" };
    });
    await page.getByText("a later one").waitFor();
    assert.equal(await block(page, "c4").count(), 0);
  }));
