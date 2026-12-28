import { describe, expect, it } from "vitest";
import type { AppEvent } from "../../../../shared/app.ts";
import {
  MINUTE,
  NOON,
  made,
  madeCall,
  madePlan,
  madeProject,
  madeStep,
  random,
} from "./madeEvents.ts";
import { add, build, eventOf, trackOf, withCalls, withPlan, type Timeline } from "./model.ts";

const keys = (model: Timeline) => model.tracks.map((track) => track.key);

describe("the tracks (section 12.5)", () => {
  it("gives a step a track, and an instruction one while there was no step", () => {
    const events = [
      made(1, "prompt", NOON),
      made(2, "read", NOON + 1),
      made(3, "edit", NOON + 2, { step: "a" }),
      made(4, "edit", NOON + 3, { step: "gone" }),
    ];
    const model = build(events, madePlan([madeStep("a")]), []);
    expect(keys(model)).toEqual(["prompt:1", "step:a"]);
    // A step of an earlier plan: its work stands under the instruction.
    expect(trackOf(model, "prompt:1")!.lanes[0]!.events.map((event) => event.id)).toEqual([
      1, 2, 4,
    ]);
    expect(trackOf(model, "step:b")).toBeNull();
  });

  it("keeps a later message to work of the app under its first instruction", () => {
    const events = [
      made(1, "prompt", NOON),
      made(2, "edit", NOON + 1),
      made(3, "prompt", NOON + 2),
      made(4, "prompt", NOON + 3, { prompt: 4 }),
    ];
    expect(keys(build(events, null, []))).toEqual(["prompt:1", "prompt:4"]);
  });

  it("has a track for the person's own edits and commits only when there are any", () => {
    const own = { call: null, prompt: null };
    const decided = made(1, "decision", NOON, { ...own, actor: "person" });
    const started = made(2, "session", NOON, { prompt: null });
    expect(keys(build([decided, started], null, []))).toEqual([]);
    const events = [
      made(3, "edit", NOON, { ...own, actor: "person" }),
      made(4, "commit", NOON + 1, { ...own, actor: "git" }),
      made(5, "commit", NOON + 2, { actor: "git" }),
    ];
    const model = build(events, null, []);
    expect(keys(model)).toEqual(["own", "prompt:1"]);
    expect(trackOf(model, "own")!.lanes.map((lane) => [lane.who, lane.events.length])).toEqual([
      ["person", 2],
    ]);
    expect(trackOf(model, "prompt:1")!.lanes[0]!.who).toBe("claude-code");
  });

  it("has one lane for each agent, and one over all of them for what is nobody's alone", () => {
    const codex = { call: "codex/b", actor: "codex", step: "a" } as const;
    const events = [
      made(1, "read", NOON, codex),
      made(2, "read", NOON + 1, { step: "a" }),
      made(3, "edit", NOON + 2, { step: "a", call: "claude-code/other" }),
      made(4, "merge", NOON + 3, { step: "a", call: null, actor: "other" }),
    ];
    const track = build(events, madePlan([madeStep("a")]), []).tracks[0]!;
    expect(track.lanes.map((lane) => lane.who)).toEqual(["codex", "claude-code"]);
    expect(track.lanes[1]!.events).toHaveLength(2);
    expect(track.whole!.events.map((event) => event.id)).toEqual([4]);
  });

  it("moves the work of a step when the plan gets it, and keeps the tracks otherwise", () => {
    const events = [made(1, "edit", NOON, { step: "a" }), made(2, "edit", NOON, { prompt: 9 })];
    const model = build(events, null, []);
    expect(keys(model)).toEqual(["prompt:1", "prompt:9"]);
    const planned = withPlan(model, madePlan([madeStep("a")]));
    expect(keys(planned)).toEqual(["prompt:9", "step:a"]);
    expect(trackOf(planned, "prompt:9")).toBe(trackOf(model, "prompt:9"));
    const later = withPlan(planned, madePlan([madeStep("a", { state: "done" })]));
    expect(later.tracks).toBe(planned.tracks);
    expect(keys(withPlan(later, null))).toEqual(keys(model));
  });

  it("ends what went on in a conversation when that ends, and takes it back", () => {
    const events = [made(1, "run", NOON, { until: null }), made(2, "run", NOON, { prompt: 2 })];
    const model = build(events, null, [madeCall("claude-code/a")]);
    expect(trackOf(model, "prompt:1")!.last).toBe(Infinity);
    const ended = { at: NOON + MINUTE, how: "closed" } as const;
    const over = withCalls(model, [madeCall("claude-code/a", { ended })]);
    expect(trackOf(over, "prompt:1")!.last).toBe(NOON + MINUTE);
    expect(trackOf(over, "prompt:2")).toBe(trackOf(model, "prompt:2"));
    expect(withCalls(over, model.calls)).toEqual(model);
  });
});

/** The same events as they arrive: a page in the middle first, commands without their end. */
function arriving(events: readonly AppEvent[], seed: number): AppEvent[][] {
  const next = random(seed);
  const middle = Math.floor(events.length / 3);
  const parts = [events.slice(middle, middle * 2), events.slice(0, middle)];
  for (let i = middle * 2; i < events.length;) {
    const size = 1 + Math.floor(next() * 3);
    parts.push(events.slice(i, i + size));
    i += size;
  }
  const late: AppEvent[] = [];
  const first = parts.map((part) =>
    part.map((event) => {
      if (next() > 0.3) return event;
      late.push(event);
      // Its step, its end and its result are known later.
      return { ...event, until: null, ok: null, step: next() < 0.5 ? null : event.step };
    }),
  );
  return [...first, ...late.map((event) => [event])];
}

describe("add", () => {
  it("gives the model of all events, however they arrive", () => {
    for (let seed = 0; seed < 25; seed++) {
      const { events, plan, calls } = madeProject(seed, 240, 8, seed % 2 ? 5_000 : 40_000);
      let model = build([], plan, calls);
      for (const part of arriving(events, seed)) model = add(model, part);
      expect(model).toEqual(build(events, plan, calls));
    }
  });

  it("gives it also when the plan and the calls come later", () => {
    const { events, plan, calls } = madeProject(3, 400, 10);
    const half = add(build([], null, []), events.slice(0, 200));
    const model = add(withCalls(withPlan(half, plan), calls), events.slice(200));
    expect(model).toEqual(build(events, plan, calls));
  });

  it("does not copy the order by ID of a long project for one more event (section 17)", () => {
    const { events, plan, calls } = madeProject(2, 5000, 20);
    const last = events.pop()!;
    const model = build(events, plan, calls);
    const next = add(model, [last]);
    expect(next.ids.old).toBe(model.ids.old);
    expect(next.ids.old.length).toBeGreaterThan(3000);
    // An old one that has ended since is found in its place, and those around it stay.
    const [before, one, after] = [events[99]!, events[100]!, events[101]!];
    const ended = { ...one, until: one.at + 5 };
    const later = add(next, [ended]);
    expect(eventOf(later, one.id)).toBe(ended);
    expect([before, after, last].map(({ id }) => eventOf(later, id))).toEqual([
      before,
      after,
      last,
    ]);
    expect(eventOf(next, one.id)).toBe(one);
  });

  it("leaves the tracks it does not concern the same objects, and the old model as it was", () => {
    const { events, plan, calls } = madeProject(1, 600, 12);
    const last = events.pop()!;
    const event = { ...last, kind: "edit", step: "s11", call: "codex/1", actor: "codex" } as const;
    const model = build(events, plan, calls);
    const copy = structuredClone(model);
    const next = add(model, [event]);
    const changed = next.tracks.filter((track) => trackOf(model, track.key) !== track);
    expect(changed.map((track) => track.key)).toEqual(["step:s11"]);
    const lanes = changed[0]!.lanes.filter(
      (lane) => !trackOf(model, "step:s11")!.lanes.includes(lane),
    );
    expect(lanes.map((lane) => lane.who)).toEqual(["codex"]);
    expect(eventOf(next, event.id)).toBe(event);
    expect(model).toEqual(copy);
    expect(add(model, [])).toBe(model);
  });
});
