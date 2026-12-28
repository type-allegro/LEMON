import { describe, expect, it } from "vitest";
import type { AppEvent } from "../../../../shared/app.ts";
import { RANK, clipAt, clipsOf, type Clip } from "./clips.ts";
import { byTime, clipKindOf, endOf } from "./events.ts";
import { MINUTE, NOON, made, madeProject } from "./madeEvents.ts";

const NONE = new Map<string, number>();
const S = 1000;
/** Clips as `kind from-to`, in seconds after noon. */
const said = (events: AppEvent[], ends = NONE) =>
  clipsOf(events, ends).clips.map(({ kind, from, to, ok }) => {
    const mark = ok === null ? "" : ok ? " ok" : " bad";
    return `${kind} ${(from - NOON) / S}-${to === Infinity ? "" : (to - NOON) / S}${mark}`;
  });
let id = 0;
const at = (kind: AppEvent["kind"], from: number, to: number | null = from, more = {}) =>
  made(++id, kind, NOON + from * S, { until: to === null ? null : NOON + to * S, ...more });

describe("the clips of a lane (section 12.5)", () => {
  it("makes one clip of neighbours of one kind within 90 s", () => {
    expect(said([at("read", 0), at("read", 90), at("read", 180)])).toEqual(["read 0-180"]);
    expect(said([at("read", 0), at("read", 91)])).toEqual(["read 0-0", "read 91-91"]);
  });

  it("counts the 90 s from the end of what lasted", () => {
    expect(said([at("run", 0, 300), at("run", 390, 400)])).toEqual(["run 0-400"]);
    expect(said([at("run", 0, 300), at("run", 391, 400)])).toEqual(["run 0-300", "run 391-400"]);
  });

  it("lets reading and editing reach to the next clip, and a command end when it ended", () => {
    expect(said([at("read", 0), at("edit", 60), at("check", 100, 120, { ok: true })])).toEqual([
      "read 0-60",
      "edit 60-100",
      "check 100-120 ok",
    ]);
    expect(said([at("run", 0, 10), at("read", 40)])).toEqual(["run 0-10", "read 40-40"]);
    expect(said([at("read", 0), at("edit", 91)])).toEqual(["read 0-0", "edit 91-91"]);
  });

  it("does not part a clip at an event that makes none", () => {
    expect(said([at("edit", 0), at("message", 20), at("edit", 40)])).toEqual(["edit 0-40"]);
  });

  it("does not part a clip where the agent only looks at something", () => {
    const edits = [at("edit", 0), at("read", 10), at("read", 20), at("plan", 25), at("edit", 30)];
    expect(said(edits)).toEqual(["edit 0-30"]);
    expect(said([at("edit", 0), at("run", 5, 7), at("edit", 30)])).toEqual(["edit 0-30"]);
    expect(said([at("read", 0), at("run", 5, 14.9), at("read", 60)])).toEqual(["read 0-60"]);
    // More than 90 s between the two edits, or a look that lasts longer than to the next one.
    const far = [at("edit", 0), at("read", 50), at("edit", 91)];
    expect(said(far)).toEqual(["edit 0-50", "read 50-91", "edit 91-91"]);
    const long = [at("edit", 0), at("read", 10, 40), at("edit", 30)];
    expect(said(long)).toEqual(["edit 0-10", "read 10-30", "edit 30-30", "read 30-40"]);
  });

  it("parts a clip where the agent does something else", () => {
    expect(said([at("edit", 0), at("run", 5, 15), at("edit", 30)])).toEqual([
      "edit 0-5",
      "run 5-15",
      "edit 30-30",
    ]);
    expect(said([at("read", 0), at("edit", 10), at("read", 20)])).toEqual([
      "read 0-10",
      "edit 10-20",
      "read 20-20",
    ]);
    expect(said([at("edit", 0), at("check", 5, 7, { ok: true }), at("edit", 10)])).toEqual([
      "edit 0-5",
      "check 5-7 ok",
      "edit 10-10",
    ]);
  });

  it("keeps checks that ended differently apart", () => {
    const events = [
      at("check", 0, 10, { ok: true }),
      at("check", 12, 20, { ok: true }),
      at("check", 22, 30, { ok: false }),
      at("check", 32, null),
    ];
    expect(said(events)).toEqual(["check 0-20 ok", "check 22-30 bad", "check 32-"]);
    // One that was not let run did not fail.
    expect(said([at("check", 0, 0, { ok: false, denied: true })])).toEqual(["check 0-0"]);
  });

  it("draws at each moment the kind that ranks first", () => {
    expect(said([at("run", 0, 100), at("wait", 40, 60)])).toEqual([
      "run 0-40",
      "wait 40-60",
      "run 60-100",
    ]);
    expect(said([at("wait", 0, 100), at("edit", 40), at("edit", 70)])).toEqual(["wait 0-100"]);
    // A server that runs for hours does not hide the edits.
    expect(said([at("run", 0, null), at("edit", 200), at("edit", 230)])).toEqual([
      "run 0-200",
      "edit 200-230",
      "run 230-",
    ]);
  });

  it("ends what nobody ended with its conversation", () => {
    const ends = new Map([["claude-code/a", NOON + 50 * S]]);
    expect(said([at("run", 0, null)], ends)).toEqual(["run 0-50"]);
    expect(said([at("run", 60, null)], ends)).toEqual(["run 60-60"]);
  });

  it("finds the clip of a moment", () => {
    const { clips } = clipsOf([at("run", 0, 10), at("run", 200, null)], NONE);
    expect(clipAt(clips, NOON - 1)).toBeNull();
    expect(clipAt(clips, NOON)).toBe(clips[0]);
    expect(clipAt(clips, NOON + 10 * S)).toBeNull();
    expect(clipAt(clips, NOON + 9e9)).toBe(clips[1]);
  });
});

describe("any lane", () => {
  const lanes = Array.from({ length: 40 }, (_, seed) => {
    const { events } = madeProject(seed, 150, 0, [4_000, 30_000, 80_000][seed % 3]);
    return events.sort(byTime);
  });

  it("has clips in order that never overlap", () => {
    for (const events of lanes) {
      const { clips } = clipsOf(events, NONE);
      for (const [i, clip] of clips.entries()) {
        expect(clip.to).toBeGreaterThanOrEqual(clip.from);
        if (i > 0) expect(clip.from).toBeGreaterThanOrEqual(clips[i - 1]!.to);
      }
    }
  });

  it("shows at the middle of an event its own kind or one that ranks before it", () => {
    let checked = 0;
    for (const events of lanes) {
      const { clips } = clipsOf(events, NONE);
      for (const event of events) {
        const kind = clipKindOf(event);
        const to = Math.min(endOf(event, NONE), event.at + 10 * MINUTE);
        if (kind === null || to === event.at) continue;
        // A short command between two reads is a tick on them.
        if (kind === "run" && to - event.at < 10_000) continue;
        const clip = clipAt(clips, (event.at + to) / 2) as Clip;
        expect(RANK[clip.kind]).toBeLessThanOrEqual(RANK[kind]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(500);
  });

  it("is the same when only the part since a change is worked out again", () => {
    let kept = 0;
    for (const events of lanes)
      for (const cut of [1, 40, 80, 120, 149]) {
        const put = events[cut]!;
        const without = events.filter((event) => event !== put);
        const old = clipsOf(without, NONE);
        const next = clipsOf(events, NONE, old, put.at);
        expect(next).toEqual(clipsOf(events, NONE));
        if (next.clips[0] === old.clips[0]) kept++;
      }
    // The answer is no use when everything is made anew each time.
    expect(kept).toBeGreaterThan(20);
  });

  it("is the same when the very event changes from which the work is taken up", () => {
    let changed = 0;
    for (const events of lanes) {
      const old = clipsOf(events, NONE);
      for (const { event: place } of old.resumes) {
        const next = events.with(place, { ...events[place]!, kind: "wait", until: null });
        expect(clipsOf(next, NONE, old, events[place]!.at)).toEqual(clipsOf(next, NONE));
        changed++;
      }
    }
    expect(changed).toBeGreaterThan(20);
  });
});
