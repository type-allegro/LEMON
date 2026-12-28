import { describe, expect, it } from "vitest";
import type { AppEvent, Call } from "../../../../shared/app.ts";
import { MINUTE, NOON, made, madeCall, madePlan, madeStep } from "./madeEvents.ts";
import { build, type Timeline } from "./model.ts";
import { goingAt, rowsOf, type TrackRow } from "./rows.ts";

const min = (minutes: number) => NOON + minutes * MINUTE;
const brief = (rows: TrackRow[]) =>
  rows.map(
    (row) => `${row.key} ${row.state} ${row.since === null ? "-" : (row.since - NOON) / MINUTE}`,
  );
const A = { step: "a" };
const B = { step: "b", call: "codex/b", actor: "codex" } as const;
const steps = (more = {}) =>
  madePlan([
    madeStep("a", { state: "doing", owners: ["claude-code/a"], started: min(0), ...more }),
    madeStep("b", { state: "doing", owners: ["codex/b"], started: min(1) }),
    madeStep("free"),
  ]);
const working = [
  madeCall("claude-code/a", { state: "working" }),
  madeCall("codex/b", { state: "working" }),
];

describe("the order of the tracks (section 12.5)", () => {
  it("puts what waits before what runs, and what ended last before what ended earlier", () => {
    const own = { call: null, prompt: null, actor: "person" } as const;
    const events: AppEvent[] = [
      made(1, "edit", min(2), A),
      made(2, "edit", min(3), B),
      made(3, "wait", min(4), { ...B, until: null }),
      made(4, "edit", min(-9), { prompt: 70 }),
      made(5, "edit", min(-5), own),
    ];
    const rows = rowsOf(build(events, steps(), working), { now: min(6) });
    expect(brief(rows)).toEqual([
      "step:b waits 4",
      "step:a runs 2",
      "own ended -",
      "prompt:70 ended -",
    ]);
    expect(rows[2]!.ended).toBe(min(-5));
  });

  it("puts the longest wait first and the oldest running task first", () => {
    const wait = { until: null };
    const events = [
      made(1, "wait", min(5), { ...A, ...wait }),
      made(2, "wait", min(3), { ...B, ...wait }),
    ];
    const waiting = rowsOf(build(events, steps(), working), { now: min(9) });
    expect(brief(waiting)).toEqual(["step:b waits 3", "step:a waits 5"]);
    // `b` turned to something new last; the rows do not change places for it.
    const running = [
      made(1, "read", min(2), A),
      made(2, "read", min(2), B),
      made(3, "run", min(8), { ...B, until: null }),
    ];
    const rows = rowsOf(build(running, steps(), working), { now: min(9) });
    expect(brief(rows)).toEqual(["step:a runs 2", "step:b runs 8"]);
  });

  it("puts work that was started in LEMON before the rest that runs, the newest first", () => {
    const calls = ["claude-code/a", "codex/n", "codex/m"].map((id, i) =>
      madeCall(id, { state: "working", ...(i > 0 && { origin: "app" as const }) }),
    );
    const of = (id: string) => ({ call: id, actor: "codex" as const, step: null });
    const events = [
      made(1, "read", min(1), A),
      made(2, "prompt", min(2), { ...of("codex/n"), prompt: null }),
      made(3, "read", min(2), { ...of("codex/n"), prompt: 2, until: null }),
      made(4, "prompt", min(5), { ...of("codex/m"), prompt: null }),
      made(5, "read", min(5), { ...of("codex/m"), prompt: 4, until: null }),
    ];
    const rows = rowsOf(build(events, steps(), calls), { now: min(9) });
    expect(rows.map((row) => row.key).slice(0, 3)).toEqual(["prompt:4", "prompt:2", "step:a"]);
  });

  it("counts a wait from the open request, not from one that was answered before", () => {
    const events = [
      made(1, "wait", min(1), { ...A, until: min(2) }),
      made(2, "wait", min(2.5), { ...A, until: null }),
    ];
    expect(rowsOf(build(events, steps(), working), { now: min(4) })[0]!.since).toBe(min(2.5));
  });

  it("goes on until its plan calls it done, whatever its conversation does meanwhile", () => {
    const events = [made(1, "edit", min(2), A), made(2, "edit", min(4), { step: "free" })];
    const of = (calls: Call[], at?: number) =>
      brief(rowsOf(build(events, steps(), calls), { now: min(9), at })).find((row) =>
        row.startsWith("step:a"),
      );
    // It works on another step now, or has no turn, or said nothing of it for a while.
    expect(of(working)).toBe("step:a runs 2");
    expect(of([madeCall("claude-code/a")])).toBe("step:a runs 2");
    expect(of(working, min(8))).toBe("step:a runs 2");
    const done = steps({ state: "done", ended: min(3) });
    const row = rowsOf(build(events, done, working), { now: min(9) }).find((r) => r.id === "a")!;
    expect([row.state, row.ended]).toEqual(["ended", min(3)]);
  });
});

describe("a conversation that ended with work in progress (section 14.2)", () => {
  const gone = (at: number) =>
    madeCall("claude-code/a", { state: "ended", ended: { at: min(at), how: "closed" } });
  const events = [
    made(1, "edit", min(2), { ...A, until: null }),
    made(2, "run", min(3), { ...B, until: null }),
  ];

  it("has stopped, and its track keeps its place among those that run", () => {
    const rows = rowsOf(build(events, steps(), [gone(5), working[1]!]), { now: min(9) });
    expect(brief(rows)).toEqual(["step:a stopped -", "step:b runs 3"]);
    expect(rows[0]!.ended).toBe(min(5));
  });

  it("goes on while another one works on the step, or LEMON does", () => {
    const both = steps({ owners: ["claude-code/a", "codex/b"] });
    const stateOf = (model: Timeline) =>
      rowsOf(model, { now: min(9) }).find(({ id }) => id === "a")!.state;
    expect(stateOf(build(events, both, [gone(5), working[1]!]))).toBe("runs");
    const merges = made(3, "merge", min(6), { ...A, call: null, actor: "other", until: null });
    expect(stateOf(build([...events, merges], steps(), [gone(5), working[1]!]))).toBe("runs");
  });

  it("had not stopped before it ended, and does not stop when the step was done", () => {
    const model = build(events, steps(), [gone(5), working[1]!]);
    const then = (at: number) => rowsOf(model, { now: min(9), at: min(at) })[0]!.state;
    expect([then(4), then(7)]).toEqual(["runs", "stopped"]);
    const done = build(events, steps({ state: "done", ended: min(4) }), [gone(5), working[1]!]);
    const row = rowsOf(done, { now: min(9) }).find(({ id }) => id === "a");
    expect(row!.state).toBe("ended");
  });
});

describe("the head of a track", () => {
  it("has the name of the step, of the instruction or of the conversation", () => {
    const events = [
      made(1, "prompt", min(0)),
      made(2, "edit", min(1), A),
      made(3, "edit", min(1), { prompt: 77 }),
      made(4, "edit", min(1), { prompt: null }),
      made(5, "edit", min(1), { prompt: null, call: null, actor: "person" }),
    ];
    const rows = rowsOf(build(events, steps(), working), { now: min(2) });
    const name = (key: string) => rows.find((row) => row.key === key)!.name;
    expect(name("step:a")).toBe("Step a");
    expect(name("prompt:1")).toBe(events[0]!.text);
    expect(name("prompt:77")).toBe("Title of claude-code/a");
    expect(name("call:claude-code/a")).toBe("Title of claude-code/a");
    expect(name("own")).toBeNull();
  });

  it("says that the work is on main after a merge that went well", () => {
    const merge = (ok: boolean) => made(2, "merge", min(2), { ...A, until: min(3), ok });
    const merged = (ok: boolean) =>
      rowsOf(
        build([made(1, "edit", min(1), A), merge(ok)], steps({ state: "done", ended: min(3) }), []),
        { now: min(5) },
      ).find((row) => row.id === "a")!.merged;
    expect(merged(true)).toBe(true);
    expect(merged(false)).toBe(false);
  });

  it("says that the agent did not finish an instruction, from when its turn was cut", () => {
    const events = [
      made(1, "prompt", min(0), { stopped: min(4) }),
      made(2, "read", min(1), { prompt: 1 }),
      made(3, "edit", min(3), { prompt: 1 }),
      made(4, "prompt", min(5)),
      made(5, "edit", min(6), { prompt: 4 }),
    ];
    const idle = [madeCall("claude-code/a", { state: "idle" })];
    const at = (moment: number | null) =>
      rowsOf(build(events, null, idle), {
        now: min(9),
        at: moment === null ? null : min(moment),
      }).map(({ key, state, cut }) => [key, state, cut]);
    expect(at(null)).toEqual([
      ["prompt:4", "ended", false],
      ["prompt:1", "ended", true],
    ]);
    expect(at(2)).toContainEqual(["prompt:1", "runs", false]);
    // Nobody had stopped it yet when its last event was over.
    expect(at(3)).toContainEqual(["prompt:1", "ended", false]);
    expect(at(4)).toContainEqual(["prompt:1", "ended", true]);
    // Its agent is at work on it again.
    const again = events.slice(0, 3);
    const working = [madeCall("claude-code/a", { state: "working" })];
    expect(rowsOf(build(again, null, working), { now: min(9) })[0]).toMatchObject({
      ...{ state: "runs", cut: false },
    });
  });

  it("leaves the agent at the instruction it works at when a message does not arrive", () => {
    const events = [
      made(1, "prompt", min(0)),
      made(2, "edit", min(1), { prompt: 1 }),
      made(3, "prompt", min(3), { prompt: 3, calls: [], stopped: min(3) }),
    ];
    const working = [madeCall("claude-code/a", { state: "working" })];
    const shown = (at: number | null, all = events) =>
      rowsOf(build(all, null, working), { now: min(9), at }).map(({ key, state, cut }) => [
        ...[key, state, cut],
      ]);
    expect(shown(null)).toEqual([
      ["prompt:1", "runs", false],
      ["prompt:3", "ended", true],
    ]);
    // It goes on with it afterwards, and was at it all the time.
    const more = [...events, made(4, "edit", min(6), { prompt: 1 })];
    expect(shown(min(5), more)).toEqual(shown(null));
    expect(shown(null, more)).toEqual(shown(null));
  });

  it("says of work in a copy how the whole of it stands", () => {
    const cutOf = (first: { stopped?: number; whole: number | null }) => {
      const calls = ["claude-code/a"];
      const events = [
        made(1, "prompt", min(0), { ...first, calls }),
        made(2, "edit", min(1), { prompt: 1 }),
        made(3, "prompt", min(2), { prompt: 1, calls }),
      ];
      const idle = [madeCall("claude-code/a", { state: "idle", run: "r" })];
      return rowsOf(build(events, null, idle), { now: min(9) }).map((row) => [row.key, row.cut]);
    };
    // Its first turn was cut and a message went on with it, or the other way round.
    expect(cutOf({ stopped: min(1), whole: null })).toEqual([["prompt:1", false]]);
    expect(cutOf({ whole: min(3) })).toEqual([["prompt:1", true]]);
  });

  it("shows a step somebody took up before its first event, and none that nobody has", () => {
    const rows = rowsOf(build([], steps(), []), { now: min(5) });
    expect(rows.map((row) => row.key).sort()).toEqual(["step:a", "step:b"]);
    expect(rows[0]!.lanes).toMatchObject([{ lane: null, top: 5, height: 26 }]);
  });

  it("shows no step the plan gave as done in which nothing happened", () => {
    const done = { state: "done", ended: min(1) } as const;
    const keys = (events: AppEvent[], at?: number) =>
      rowsOf(build(events, steps(done), []), { now: min(5), at }).map((row) => row.key);
    expect(keys([])).toEqual(["step:b"]);
    expect(keys([], min(1))).toEqual(["step:b"]);
    expect(keys([made(1, "read", min(0), A)]).sort()).toEqual(["step:a", "step:b"]);
  });

  it("marks the chosen one", () => {
    const rows = rowsOf(build([], steps(), []), { now: min(5), chosen: "step:b" });
    expect(rows.filter((row) => row.chosen).map((row) => row.key)).toEqual(["step:b"]);
  });
});

describe("the place of a track", () => {
  it("has the sizes of the drafts for one and for two agents, and grows by a line for each more", () => {
    const events = [
      made(1, "edit", min(1), A),
      made(2, "edit", min(2), { ...B, step: "a" }),
      made(3, "merge", min(3), { ...A, call: null, actor: "other" }),
      made(4, "edit", min(4), { ...B, prompt: 8, step: null }),
    ];
    const rows = rowsOf(build(events, steps({ owners: [] }), []), { now: min(5) });
    const two = rows.find((row) => row.id === "a")!;
    expect(two.height).toBe(52);
    expect(two.lanes.map((lane) => [lane.top, lane.height])).toEqual([
      [4, 21],
      [27, 21],
    ]);
    expect(two.whole).toMatchObject({ top: 4, height: 44 });
    expect(rows.find((row) => row.id === "8")!.height).toBe(36);
    expect(rows.map((row) => row.top)).toEqual(
      rows.map((_, i) => rows.slice(0, i).reduce((sum, row) => sum + row.height, 0)),
    );
    const three = [...events, made(5, "edit", min(4), { ...A, call: "cursor/c", actor: "cursor" })];
    const more = rowsOf(build(three, steps(), []), { now: min(5) });
    expect(more.find((row) => row.id === "a")!.height).toBe(75);
  });
});

describe("the tracks at an earlier time (section 12.9)", () => {
  const events = [
    made(1, "edit", min(1), A),
    made(2, "wait", min(2), { ...A, until: min(4) }),
    made(3, "merge", min(5), { ...A, until: min(6), ok: true }),
    made(4, "read", min(5), B),
    made(5, "run", min(6), { ...B, until: null }),
  ];
  const model = build(events, steps({ state: "done", ended: min(6) }), working);
  const then = (at: number) => brief(rowsOf(model, { now: min(9), at: min(at) }));

  it("tells what waited, ran, had ended and had not begun", () => {
    expect(then(0.5)).toEqual(["step:a runs 0", "step:b ahead -"]);
    expect(then(3)).toEqual(["step:a waits 2", "step:b runs 1"]);
    expect(then(5.5)).toEqual(["step:a runs 5", "step:b runs 5"]);
    expect(then(7)).toEqual(["step:b runs 6", "step:a ended -"]);
  });

  it("says of an instruction that it went on only while its conversation was at it", () => {
    const at = { prompt: 6 };
    const all = build(
      [
        made(6, "prompt", min(1), { prompt: null }),
        made(7, "read", min(1.5), at),
        made(8, "edit", min(3), { ...A, ...at }),
        // The turn ends with a word about all of it.
        made(9, "message", min(7), at),
      ],
      steps({ state: "done", ended: min(6) }),
      working,
    );
    const told = (moment: number) =>
      brief(rowsOf(all, { now: min(9), at: min(moment) })).filter((row) => !row.includes(":b "));
    expect(told(2)).toEqual(["step:a runs 0", "prompt:6 runs 1.5"]);
    expect(told(4)).toEqual(["step:a runs 3", "prompt:6 ended -"]);
    expect(goingAt(all, { now: min(9), at: min(4) })).toBe(2);
    // It stands where its own last work ended, not at the moment that is shown.
    expect(told(6.5)).toEqual(["step:a ended -", "prompt:6 ended -"]);
    const ended = (moment: number) =>
      rowsOf(all, { now: min(9), at: min(moment) }).find((row) => row.key === "prompt:6")!.ended;
    expect([ended(4), ended(6.5), ended(8)]).toEqual([min(1.5), min(1.5), min(7)]);
  });

  it("has a conversation rest from the end of its turn to the next words of the person", () => {
    // A later message to work that was started in the app belongs to its first instruction.
    const at = { prompt: 6, call: "codex/c", actor: "codex" } as const;
    const all = build(
      [
        made(6, "prompt", min(1), { ...at, prompt: null }),
        made(7, "edit", min(2), at),
        made(8, "prompt", min(7), at),
        made(9, "edit", min(8), at),
      ],
      null,
      [madeCall("codex/c")],
    );
    const told = (moment: number) => brief(rowsOf(all, { now: min(9), at: min(moment) }));
    expect(told(1.5)).toEqual(["prompt:6 runs 1"]);
    expect(told(5)).toEqual(["prompt:6 ended -"]);
    expect(told(7.5)).toEqual(["prompt:6 runs 2"]);
  });

  it("has what came next above what had ended", () => {
    const late = made(6, "edit", min(8), { files: ["c.ts"], prompt: 6 });
    const all = build([...events, late], steps({ state: "done", ended: min(6) }), working);
    expect(brief(rowsOf(all, { now: min(9), at: min(7) }))).toEqual([
      "step:b runs 6",
      "prompt:6 ahead -",
      "step:a ended -",
    ]);
  });

  it("does not say that it is on main before it was", () => {
    const at = (moment: number) =>
      rowsOf(model, { now: min(9), at: min(moment) }).find((row) => row.id === "a")!.merged;
    expect([at(5.5), at(7)]).toEqual([false, true]);
  });
});

describe("the work of another moment (section 17)", () => {
  /** `of`, and how often somebody read one of its fields that `which` names. */
  const counted = <T extends object>(of: T, count: { reads: number }, which: RegExp): T =>
    new Proxy(of, {
      get(target, key) {
        if (typeof key === "string" && which.test(key)) count.reads++;
        return Reflect.get(target, key);
      },
    });
  const prompts = Array.from({ length: 50 }, (_, i) => [
    made(2 * i + 1, "prompt", min(i), {
      prompt: null,
      step: null,
      text: { code: "x", args: {}, text: `Task ${i}` },
    }),
    made(2 * i + 2, "edit", min(i), { prompt: 2 * i + 1, step: null }),
  ]).flat();

  it("looks for the names of the tasks once", () => {
    const [plain, events] = [build(prompts, null, working), { reads: 0 }];
    const model: Timeline = {
      ...plain,
      ids: { ...plain.ids, latest: counted(plain.ids.latest, events, /^\d+$/) },
    };
    const first = rowsOf(model, { now: min(90), at: min(40) });
    expect(first.filter((row) => row.name !== null)).toHaveLength(50);
    expect(events.reads).toBeGreaterThan(50);
    events.reads = 0;
    const next = rowsOf(model, { now: min(90), at: min(20) });
    expect(events.reads).toBe(0);
    expect(next).toEqual(rowsOf(plain, { now: min(90), at: min(20) }));
  });

  it("the tracks and the number of tasks share what each did then", () => {
    const [plain, tracks] = [build(prompts, null, working), { reads: 0 }];
    const model: Timeline = {
      ...plain,
      tracks: plain.tracks.map((track) => counted(track, tracks, /^first$/)),
    };
    const rows = rowsOf(model, { now: min(90), at: min(20) });
    expect(tracks.reads).toBe(50);
    const going = goingAt(model, { now: min(91), at: min(20) });
    expect(tracks.reads).toBe(50);
    expect(going).toBe(rows.filter(({ state }) => state === "runs" || state === "waits").length);
    // Another moment is another answer, and so is now.
    goingAt(model, { now: min(91), at: min(30) });
    expect(tracks.reads).toBe(100);
    goingAt(model, { now: min(91) });
    goingAt(model, { now: min(92) });
    expect(tracks.reads).toBe(200);
  });
});
