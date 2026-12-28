import { describe, expect, it } from "vitest";
import type { AppEvent } from "../../../../shared/app.ts";
import { drawn, type DrawnTrack, type Seen } from "./draw.ts";
import { MINUTE, NOON, made, madeCall, madePlan, madeProject, madeStep } from "./madeEvents.ts";
import { build } from "./model.ts";
import { rowsOf } from "./rows.ts";
import { LONGEST_MS, SHORTEST_MS, liveScale, moveBy, wholeScale, xOf } from "./scale.ts";

const words = { read: 25, plan: 25, edit: 25, check: 37, run: 19, bench: 56, merge: 31, wait: 25 };
const W = 1204;
const min = (minutes: number) => NOON + minutes * MINUTE;
const plan = madePlan([madeStep("a")]);
/** What is drawn of these events 20 minutes after noon. */
function draw(events: AppEvent[], more: Partial<Seen> = {}, scale = liveScale(W, min(20))) {
  const model = build(events, plan, [madeCall("claude-code/a")]);
  const at = more.at ?? null;
  const rows = rowsOf(model, { now: min(20), at });
  return drawn(rows, scale, { now: min(20), top: 0, bottom: 400, words, ...more });
}
const SCALE = liveScale(W, min(20));

describe("what is drawn (section 12.5)", () => {
  it("draws a clip from its start to its end with the gap of the drafts", () => {
    const [track] = draw([made(1, "run", min(0), { until: min(5) })]);
    const [clip] = track!.clips;
    expect(clip).toMatchObject({ kind: "run", who: "claude-code", top: 5, height: 26, word: true });
    expect(clip!.x).toBeCloseTo(xOf(SCALE, min(0)));
    expect(clip!.width).toBeCloseTo(5 * 26 - 1.5);
  });

  it("ends at now what goes on", () => {
    const [clip] = draw([made(1, "run", min(10), { until: null })])[0]!.clips;
    expect(clip!.x + clip!.width + 1.5).toBeCloseTo(SCALE.live!);
  });

  it("draws what began just now before now, not after it", () => {
    const [clip] = draw([made(1, "wait", min(20), { until: null })])[0]!.clips;
    expect(clip!.width).toBeCloseTo(2.5);
    expect(clip!.x + clip!.width).toBeLessThan(SCALE.live!);
  });

  it("shows no word that has no room, and the sign alone where only that fits", () => {
    const check = (minutes: number) =>
      draw([made(1, "check", min(0), { until: min(minutes), ok: false })])[0]!.clips[0]!;
    expect(check(3)).toMatchObject({ word: true, mark: "failed" });
    expect(check(1)).toMatchObject({ word: false, mark: "failed" });
    expect(check(0.5)).toMatchObject({ word: false, mark: null });
  });

  it("cuts a clip at the left edge, so that its word is seen", () => {
    const [clip] = draw([made(1, "run", min(-600), { until: min(5) })])[0]!.clips;
    expect(clip).toMatchObject({ x: 0, word: true });
  });

  it("draws what is of the whole track over the lanes, which make room for it", () => {
    const step = { step: "a" };
    const tracks = draw([
      made(1, "run", min(0), { ...step, until: min(9) }),
      made(2, "run", min(0), { ...step, until: min(2), call: "codex/b", actor: "codex" }),
      made(3, "merge", min(4), { ...step, until: min(6), call: null, actor: "other" }),
    ]);
    const clips = tracks[0]!.clips.map(({ who, top, height, from, to }) => [
      ...[who, top, height, (from - NOON) / MINUTE, (to - NOON) / MINUTE],
    ]);
    expect(clips).toEqual([
      ["claude-code", 4, 21, 0, 4],
      ["claude-code", 4, 21, 6, 9],
      ["codex", 27, 21, 0, 2],
      ["other", 4, 44, 4, 6],
    ]);
  });

  it("parts a clip at the playhead and draws the rest without its word (section 12.9)", () => {
    const events = [made(1, "run", min(0), { until: min(9) }), made(2, "edit", min(12))];
    const { clips, ticks } = draw(events, { at: min(4) })[0]!;
    expect(clips.map(({ late, word }) => [late, word])).toEqual([
      [false, true],
      [true, false],
      [true, false],
    ]);
    expect(clips[0]!.x + clips[0]!.width + 1.5).toBeCloseTo(xOf(SCALE, min(4)));
    expect(ticks.map((tick) => tick.late)).toEqual([false, true]);
  });

  it("has a tick for each event, on its clip or on the bare line", () => {
    const events = [
      made(1, "read", min(1)),
      made(2, "read", min(2)),
      made(3, "message", min(2.5)),
      made(4, "commit", min(9)),
    ];
    const { ticks } = draw(events)[0]!;
    expect(ticks.map((tick) => [tick.event, tick.count, tick.clip])).toEqual([
      [1, 1, 0],
      [2, 1, -1],
      [3, 1, -1],
      [4, 1, -1],
    ]);
    expect(ticks[0]!.x).toBeCloseTo(xOf(SCALE, min(1)) + 2);
  });

  it("does not hide a request that waits behind what took longer", () => {
    const events = [
      made(1, "run", min(19), { until: min(19.98) }),
      made(2, "wait", min(19.99), { until: null }),
    ];
    const far = wholeScale(W, NOON - LONGEST_MS, min(20));
    expect(draw(events, {}, far)[0]!.clips.map((clip) => clip.kind)).toEqual(["wait"]);
    const answered = [events[0]!, { ...events[1]!, until: min(19.995) }];
    expect(draw(answered, {}, far)[0]!.clips.map((clip) => clip.kind)).toEqual(["run"]);
  });

  it("gives a request that has just come its room beside the clip before it", () => {
    const events = [
      made(1, "edit", min(10), { until: min(19.99) }),
      made(2, "wait", min(19.99), { until: null }),
    ];
    const { clips } = draw(events)[0]!;
    expect(clips.map((clip) => clip.kind)).toEqual(["edit", "wait"]);
    expect(clips[1]!.width).toBeCloseTo(2.5);
    expect(clips[0]!.x + clips[0]!.width).toBeLessThan(clips[1]!.x);
  });

  it("does not say how checks ended that are drawn as one", () => {
    const check = (id: number, at: number, ok: boolean) =>
      made(id, "check", min(at), { until: min(at + 0.01), ok });
    const wide = { ...SCALE, perPx: SCALE.perPx * 200, from: min(-5_000) };
    const [clip, more] = draw([check(1, 0, true), check(2, 0.5, false)], {}, wide)[0]!.clips;
    expect(clip).toMatchObject({ kind: "check", mark: null });
    expect(more).toBeUndefined();
    // Also where so much is drawn as one that there would be room for a sign.
    const many = Array.from({ length: 90 }, (_, i) => check(i + 1, i / 5, i % 2 === 0));
    const { clips } = draw(many, { most: 12 })[0]!;
    expect(Math.max(...clips.map(({ width }) => width))).toBeGreaterThan(18);
    expect(clips.map(({ mark }) => mark).filter(Boolean)).toEqual([]);
  });

  it("draws only the rows on screen", () => {
    const events = [1, 2, 3, 4].map((id) => made(id, "edit", min(id), { prompt: id }));
    const tracks = draw(events, { top: 40, bottom: 80 });
    expect(tracks.map((track) => track.key)).toEqual(["prompt:3", "prompt:2"]);
  });
});

describe("any project at any scale", () => {
  const { events, plan: big, calls, now } = madeProject(5, 6_000, 40, 8_000);
  const model = build(events, big, calls);
  const place = (tracks: DrawnTrack[], check: (track: DrawnTrack) => void) => tracks.forEach(check);

  it("has at most 600 boxes that never overlap, and ticks that can be told apart", () => {
    const rows = rowsOf(model, { now });
    let full = 0;
    for (let span = SHORTEST_MS; span <= LONGEST_MS; span *= 1.7)
      for (const back of [0, 0.4, 5]) {
        const live = liveScale(W, now, span / W);
        const scale = moveBy(live, back * W, model.events[0]!.at, now);
        for (const bottom of [166, 1200]) {
          const tracks = drawn(rows, scale, { now, top: 0, bottom, words });
          const count = tracks.reduce((sum, t) => sum + t.clips.length + t.ticks.length, 0);
          expect(count).toBeLessThanOrEqual(600);
          full = Math.max(full, count);
          place(tracks, ({ clips, ticks }) => {
            clips.forEach((clip, i) => {
              const last = clips[i - 1];
              expect(clip.width).toBeGreaterThanOrEqual(1);
              expect(clip.x + clip.width).toBeLessThanOrEqual(W);
              if (last?.who === clip.who) expect(clip.x).toBeGreaterThan(last.x + last.width);
            });
            ticks.forEach(({ x, who }, i) => {
              const last = ticks[i - 1];
              if (last?.who === who) expect(x - last.x).toBeGreaterThan(2.9);
            });
          });
        }
      }
    expect(full).toBeGreaterThan(400);
  });

  it("covers a lane's clips by those of the whole track nowhere", () => {
    const rows = rowsOf(model, { now });
    const tracks = drawn(rows, wholeScale(W, model.events[0]!.at, now), {
      ...{ now, top: 0, bottom: 1200, words, most: 5000 },
    });
    let whole = 0;
    place(tracks, ({ clips }) => {
      for (const over of clips.filter((clip) => clip.who === "other")) {
        whole++;
        for (const clip of clips)
          if (clip.who !== "other" && clip.width > 6 && over.width > 6)
            expect(clip.x >= over.x + over.width || over.x >= clip.x + clip.width).toBe(true);
      }
    });
    expect(whole).toBeGreaterThan(5);
  });

  it("does not flicker while the picture moves", () => {
    const rows = rowsOf(model, { now });
    const scale = wholeScale(W, model.events[0]!.at, now);
    const view = { now, top: 0, bottom: 166, words };
    const ids = (moved: number) =>
      drawn(rows, { ...scale, from: scale.from + moved * scale.perPx }, view).flatMap((track) =>
        track.ticks.filter((t) => t.x > 40 && t.x < W - 40).map((t) => [t.event, t.count]),
      );
    const seen = new Set(ids(0).map(String));
    const next = ids(7.3).map(String);
    // Only those that came in at the edge are new.
    expect(next.filter((id) => !seen.has(id)).length).toBeLessThan(12);
    expect(next.length).toBeGreaterThan(100);
  });
});
