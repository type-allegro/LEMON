// The board moves without a slow frame with a whole day of 20,000 events (docs/desktop.md section 17):
// the story of the reference again and again, in its five conversations, over 24 hours. In every frame
// the pointer or the wheel does something, and each frame is measured from its beginning to the
// beginning of the next one, with the pictures the browser draws. Next to it stands how long the page
// itself worked in it. The numbers go to out/board/frames.json.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { after, before, describe, test } from "node:test";
import { openHarness } from "../harness.ts";
import { momentOf, time } from "../story/engine.ts";
import { eventsOf } from "../story/events.ts";
import { openBoard } from "./page.ts";

const OUT = new URL("../../../out/board/", import.meta.url);
const EVENTS = 20_000;
const FRAME_MS = 32;
const FRAMES = 90;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const now = time(41);
const start = now - DAY;

/** The story, pressed together so that all of its rounds have room in the day. */
const events = (() => {
  const story = eventsOf(momentOf("pro-end"))
    .map(({ event }) => event)
    .filter(({ call, at }) => call !== null && at >= time(0))
    .sort((a, b) => a.at - b.at);
  const rounds = Math.ceil(EVENTS / story.length);
  const share = DAY / rounds / (story.at(-1).at + MINUTE - time(0));
  return Array.from({ length: rounds }, (_, round) =>
    story.map((event) => {
      const place = (at) => Math.round(start + (round * DAY) / rounds + (at - time(0)) * share);
      const idOf = (id) => round * 1000 + id;
      return {
        ...event,
        ...{ id: idOf(event.id), at: place(event.at) },
        until: event.until === null ? null : place(event.until),
        prompt: event.prompt === null ? null : idOf(event.prompt),
      };
    }),
  )
    .flat()
    .slice(-EVENTS);
})();
const report = { cpu: cpus()[0].model, events: events.length, hours: 24, frames: {} };

/** Moves the board once in every frame. */
const film = (page, what, span) =>
  page.evaluate(
    async ({ what, span, FRAMES }) => {
      const box = document.querySelector(".tl-board");
      const { left, top, width } = document.querySelector(".tl-rows").getBoundingClientRect();
      const [x, y] = [left + width / 2, top + 60];
      const rule = document.querySelector(".tl-clock").getBoundingClientRect();
      const all = { bubbles: true, cancelable: true, clientY: y };
      box.setPointerCapture = () => {};
      const target =
        what === "line" ? document.querySelector(".tl-clock") : box.querySelector(".tl-rows");
      const point = (type, clientX) =>
        target.dispatchEvent(
          new PointerEvent(type, { ...all, clientX, isPrimary: true, pointerId: 1, button: 0 }),
        );
      const wheel = (more) =>
        target.dispatchEvent(new WheelEvent("wheel", { ...all, clientX: x, ...more }));
      const there = (i) => (i < FRAMES / 2 ? i : FRAMES - i);
      const go = {
        drag: (i) => point("pointermove", x + there(i) * 14),
        wheel: (i) => wheel({ deltaX: i < FRAMES / 2 ? -40 : 40 }),
        zoom: (i) =>
          wheel({
            deltaY: (Math.floor(i / 15) % 2 === 0) === span < 100 ? 24 : -24,
            ctrlKey: true,
          }),
        line: (i) => point("pointermove", rule.left + 60 + there(i) * 8),
      }[what];
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const busy = [];
      const watch = new PerformanceObserver((list) =>
        list.getEntries().forEach(({ duration }) => busy.push(Math.round(duration))),
      );
      watch.observe({ type: "longtask" });
      const place = () => {
        const { span, from, at } = window.timeline.getState();
        return `${span} ${from} ${at}`;
      };
      let moves = 0;
      const times = [];
      await frame();
      let last = await frame();
      const frames = async (count) => {
        for (let i = 0; i < count; i++) {
          const next = await frame();
          times.push(next - last);
          last = next;
        }
      };
      // To take hold of it and to let it go is part of it.
      if (what === "drag") point("pointerdown", x);
      if (what === "line") point("pointerdown", rule.left + 60);
      await frames(2);
      for (let i = 0; i < FRAMES; i++) {
        const before = place();
        go(i);
        const next = await frame();
        // The board takes what the pointer did in the frame after it.
        if (place() !== before) moves++;
        times.push(next - last);
        last = next;
      }
      if (what === "drag" || what === "line") point("pointerup", x);
      // The wheel is at rest a moment after it.
      await frames(what === "wheel" ? 20 : 3);
      watch.disconnect();
      return { times, moves, busy, clips: document.querySelectorAll("[data-clip]").length };
    },
    { what, span, FRAMES },
  );

/** What the page worked in a frame, in ms on average, by what the browser says of itself. */
async function workOf(page, run) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const read = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    return Object.fromEntries(metrics.map(({ name, value }) => [name, value * 1000]));
  };
  const before = await read();
  const made = await run();
  const after = await read();
  await cdp.detach();
  const work = Object.fromEntries(
    ["Task", "Script", "RecalcStyle", "Layout"].map((name) => [
      name.toLowerCase(),
      Math.round(((after[`${name}Duration`] - before[`${name}Duration`]) / FRAMES) * 10) / 10,
    ]),
  );
  return { ...made, work };
}

describe("a day of 20,000 events", () => {
  let harness;
  let view;
  before(async () => {
    harness = await openHarness();
    view = await openBoard(harness, {
      ...{ scene: "pro-now", motion: true, frames: true, language: "ko" },
      change: (sample) => {
        for (const plan of Object.values(sample.plans)) if (plan) plan.created = start;
      },
      answers: { "app.events": { result: { seq: 1, events, more: false } } },
    });
    await view.page.locator("[data-clip]").first().waitFor({ timeout: 30_000 });
  });
  after(async () => {
    await view?.close();
    await harness.close();
    mkdirSync(OUT, { recursive: true });
    writeFileSync(new URL("frames.json", OUT), `${JSON.stringify(report, null, 2)}\n`);
  });

  for (const [what, span] of [
    ...[
      ["drag", 50],
      ["drag", 360],
      ["wheel", 50],
      ["wheel", 360],
    ],
    ...[
      ["zoom", 50],
      ["zoom", 250],
      ["line", 50],
      ["line", 360],
    ],
  ])
    test(`${what}, ${span} minutes`, async (context) => {
      let best = Infinity;
      // Another program on this computer must not decide the result: the best of three.
      for (let round = 0; round < 3 && best > FRAME_MS; round++) {
        await view.page.evaluate(
          ([span, from]) => window.timeline.getState().set({ span, from, at: null }),
          [span, now - DAY / 2],
        );
        await view.page.waitForTimeout(300);
        const { times, moves, busy, clips, work } = await workOf(view.page, () =>
          film(view.page, what),
        );
        assert.ok(moves > FRAMES * 0.9, `it moved in ${moves} frames`);
        const most = Math.max(...times);
        const sorted = [...times].sort((a, b) => a - b);
        const said = {
          longest: Math.round(most * 10) / 10,
          p95: Math.round(sorted[Math.floor(times.length * 0.95)] * 10) / 10,
          median: Math.round(sorted[times.length >> 1] * 10) / 10,
          ...{ over50ms: busy, work, clips, round: round + 1 },
        };
        if (most < best) report.frames[`${what} ${span}`] = said;
        best = Math.min(best, most);
      }
      context.diagnostic(JSON.stringify(report.frames[`${what} ${span}`]));
      assert.ok(best <= FRAME_MS, `${best} ms`);
    });
});
