// How long the calculations of the timeline take (docs/desktop.md section 17): medians on this
// computer, for a project of 50,000 events and 200 steps, and for the hardest one, where all events
// belong to one instruction. The numbers of every round are written to out/timeline/speed.json.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { test } from "node:test";
import {
  add,
  axisOf,
  build,
  drawn,
  kept,
  listOf,
  liveScale,
  pastAt,
  playback,
  rowsOf,
  wholeScale,
} from "../../../ui/pro/timeline/calc/index.ts";
import { madeProject } from "../../../ui/pro/timeline/calc/madeEvents.ts";

const OUT = new URL("../../../out/timeline/", import.meta.url);
const words = { read: 25, plan: 25, edit: 25, check: 37, run: 19, bench: 56, merge: 31, wait: 25 };
const EVENTS = 50_000;
const WIDTH = 1204;
const report = { cpu: cpus()[0].model, node: process.version, events: EVENTS, times: {} };

function median(name, runs, work) {
  const times = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    work(i);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const round = (n) => Math.round(n * 1000) / 1000;
  const result = {
    runs,
    median: round(times[runs >> 1]),
    p95: round(times[Math.floor(runs * 0.95)]),
  };
  (report.times[name] ??= []).push(result);
  return result.median;
}

/**
 * What two of up to three rounds say, their middle median: another program on this computer can
 * spoil one round, and one lucky round does not hide two slow ones.
 */
function within(limit, name, runs, work) {
  const medians = [];
  const fast = () => medians.filter((one) => one < limit).length;
  while (fast() < 2 && medians.length - fast() < 2) medians.push(median(name, runs, work));
  if (medians.length > 2 || fast() < 2)
    console.log(`${name}: ${medians.join(", ")} ms, the limit is ${limit}`);
  return medians.sort((a, b) => a - b)[1];
}

for (const [name, steps] of [
  ["200 steps", 200],
  ["one instruction", 0],
]) {
  test(name, () => {
    const { events, plan, calls, now } = madeProject(1, EVENTS, steps, 25_000);
    if (steps === 0) for (const event of events) event.prompt = event.call === null ? null : 1;
    const say = (what) => `${name}: ${what}`;

    assert.ok(within(150, say("build"), 15, () => build(events, plan, calls)) < 150);

    let model = build(events, plan, calls);
    assert.equal(model.events.length, EVENTS);
    const last = events.at(-1);
    let id = EVENTS;
    const added = within(1, say("add one event"), 200, (i) => {
      const step = steps ? `s${steps - 1 - (i % 3)}` : null;
      const at = now + i * 1000;
      model = add(model, [{ ...last, id: ++id, at, until: at, kind: "edit", step, prompt: 1 }]);
    });
    assert.ok(added < 1, `${added} ms`);

    const later = now + 201_000;
    let rows = rowsOf(model, { now: later });
    const whole = wholeScale(WIDTH, model.events[0].at, later);
    let most = 0;
    let slowest = 0;
    for (const span of [10_000, 60_000, 46 * 60_000, 86_400_000, 30 * 86_400_000]) {
      const live = liveScale(WIDTH, later, span / WIDTH);
      for (const [where, scale] of [
        ["live", live],
        ["middle", { ...live, from: (model.events[0].at + later - span) / 2, live: null }],
      ])
        for (const bottom of [166, 900]) {
          const seen = { now: later, top: 0, bottom, words };
          const what = say(`draw ${span / 60_000} min, ${where}, ${bottom} px`);
          const time = within(3, what, 40, () => {
            const tracks = drawn(rows, scale, seen);
            axisOf(scale, { now: later, language: "ko" });
            const count = tracks.reduce((sum, t) => sum + t.clips.length + t.ticks.length, 0);
            most = Math.max(most, count);
          });
          slowest = Math.max(slowest, time);
        }
    }
    report.times[say("slowest draw")] = [{ median: slowest, boxes: most }];
    assert.ok(slowest < 3, `${slowest} ms`);
    assert.ok(most <= 600 && most > 100, `${most} boxes`);

    // A frame of the live picture: the rows, the clips and the axis at a new now.
    median(say("rows"), 60, (i) => (rows = rowsOf(model, { now: later + i })));
    const at = (model.events[0].at + later) / 2;
    median(say("frame of a moving playhead"), 60, (i) => {
      const then = { now: later, at: at + i * 60_000 };
      const moved = rowsOf(model, then);
      drawn(moved, kept(whole, later), { ...then, top: 0, bottom: 166, words });
    });
    median(say("earlier time"), 40, (i) => pastAt(model, at + i * 60_000));
    median(say("playback"), 40, () => playback(model.events, at, later));
    median(say("list, filtered"), 40, () => listOf(model, { who: null, kinds: new Set(["edit"]) }));

    mkdirSync(OUT, { recursive: true });
    writeFileSync(new URL("speed.json", OUT), JSON.stringify(report, null, 2) + "\n");
  });
}
