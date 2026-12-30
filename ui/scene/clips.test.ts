// The clips of the timeline (docs/canvas-timeline.md section 6), one of each kind, and their rows.
// Minutes count from noon.
import { expect, it } from "vitest";
import type { AppEvent } from "../../shared/app.ts";
import { clipsOf, rowsByAgent, rowsByFeature, rowsByFile, type SceneClip } from "./clips.ts";
import { scenePast } from "./past.ts";
import { sceneNow } from "./scene.ts";
import {
  A,
  B,
  asks,
  did,
  feature,
  made,
  madeCall,
  madeStep,
  min,
  MINUTE,
  nas,
  told,
  waited,
} from "./testing.ts";
import type { Told } from "./then.ts";

const at = (id: number, kind: AppEvent["kind"], minute: number, more: Partial<AppEvent> = {}) =>
  made(id, kind, min(minute), { step: "a", ...more });
const lines = (added: number, removed: number) => ({ lines: { added, removed } });
const both = [madeCall(A, { state: "working" }), madeCall(B, { agent: "codex", state: "working" })];

const laid = (all: Told, minute: number) => clipsOf(all, sceneNow(all, min(minute)));
const since = (time: number | null) => (time === null ? null : (time - min(0)) / MINUTE);
const spans = (clips: readonly SceneClip[]) =>
  clips.map(({ kind, step, from, to }) => [kind, step, since(from), since(to)]);

it("makes one clip of what a conversation did on a step, with what was done in it", () => {
  const events = [
    at(1, "read", 0),
    at(2, "edit", 1, lines(10, 2)),
    at(3, "edit", 2, lines(5, 0)),
    at(4, "edit", 2.5, { ok: false, ...lines(90, 0) }),
    at(5, "check", 6, { until: min(8), ok: false }),
  ];
  const { done } = laid(told([did("a", 0, 9)], { events }), 10);
  expect(spans(done)).toEqual([["work", "a", 0, 8]]);
  expect(done[0]).toMatchObject({ call: A, feature: "f", lines: { added: 15, removed: 2 } });
  expect(done[0]!.parts.map(({ kind, ok, lines }) => [kind, ok, lines])).toEqual([
    ["read", null, 0],
    ["edit", null, 17],
    ["check", false, 0],
  ]);
  expect(done[0]!.parts[1]!.edits).toEqual([
    { at: min(1), lines: 12 },
    { at: min(2), lines: 5 },
  ]);
});

it("lets the last clip go on while its conversation works on the step", () => {
  const events = [at(1, "edit", 1)];
  const to = (more: Partial<Told>, step = did("a", 0, null)) =>
    since(laid(told([step], { events, ...more }), 5).done[0]!.to);
  expect(to({})).toBeNull();
  expect(to({ calls: [madeCall(A, { state: "idle" })] })).toBe(1);
  expect(to({}, did("a", 0, 3))).toBe(1);
});

it("begins another clip for another step and for work on none", () => {
  const events = [
    at(1, "edit", 1),
    at(2, "edit", 2, { step: "b" }),
    at(3, "edit", 3, { step: "of an old plan", prompt: 7 }),
    at(4, "edit", 4),
  ];
  const { done } = laid(told([did("a", 0, 5), did("b", 0, 5)], { events }), 9);
  expect(spans(done)).toEqual([
    ["work", "a", 1, 1],
    ["work", "b", 2, 2],
    ["work", null, 3, 3],
    ["work", "a", 4, 4],
  ]);
  expect(done[2]).toMatchObject({ prompt: 7, feature: null });
});

it("parts a clip where a turn was over, not where the agent was thinking", () => {
  const events = [
    at(1, "edit", 0),
    at(2, "edit", 9),
    at(3, "prompt", 9.5),
    at(4, "edit", 10),
    at(5, "prompt", 30),
    at(6, "edit", 31),
  ];
  expect(spans(laid(told([did("a", 0, 40)], { events }), 41).done)).toEqual([
    ["work", "a", 0, 10],
    ["work", "a", 31, 31],
  ]);
});

it("makes a clip of a wait, and cuts the work there", () => {
  const events = [at(1, "edit", 1), at(2, "run", 2, { until: min(9) }), waited(3, "a", 3, 6)];
  const { done } = laid(told([did("a", 0, 9)], { events }), 10);
  expect(spans(done)).toEqual([
    ["work", "a", 1, 3],
    ["wait", "a", 3, 6],
    ["work", "a", 6, 9],
  ]);
  expect(done[1]).toMatchObject({ request: null, number: null, parts: [] });
});

it("gives an open wait its request and number, also before its event is read", () => {
  const requests = [asks("old", "b", 1, { call: B }), asks("q", "a", 4), asks("r", "a", 5)];
  const steps = [did("a", 0, null), did("b", 0, null, { owners: [B] })];
  const events = [at(1, "edit", 1), waited(2, "a", 4, null)];
  const { done } = laid(told(steps, { events, requests, calls: both }), 6);
  expect(spans(done)).toEqual([
    ["work", "a", 1, 1],
    ["wait", "b", 1, null],
    ["wait", "a", 4, null],
  ]);
  expect(done.map(({ call, request, number }) => [call, request, number])).toEqual([
    [A, null, null],
    [B, "old", 1],
    [A, "q", 2],
  ]);
});

it("gives a wait of work in copies to the conversation that worked on the step", () => {
  const events = [{ ...waited(1, "a", 2, 3), call: null }];
  expect(laid(told([did("a", 0, 5)], { events }), 6).done).toMatchObject([
    { kind: "wait", call: A },
  ]);
});

it("expects what is left right of now", () => {
  const steps = [
    did("a", 0, null, { minutes: 10 }),
    madeStep("b", { minutes: 5, after: ["a"] }),
    madeStep("c", { minutes: 0, after: ["b"] }),
  ];
  const requests = [asks("q", "a", 3)];
  const { expected } = laid(told(steps, { requests }), 4);
  expect(expected.map(({ id, why, from, to }) => [id, why, since(from), since(to)])).toEqual([
    ["a", "waiting", 5, 12],
    ["b", "todo", 12, 17],
  ]);
  expect(expected.map(({ call, request }) => [call, request])).toEqual([
    [A, "q"],
    [A, "q"],
  ]);
  expect(laid(told(steps), 4).expected[0]).toMatchObject({
    why: "doing",
    from: min(4),
    request: null,
  });
});

it("marks what was saved, checked and decided", () => {
  const events = [
    at(1, "edit", 1),
    at(2, "edit", 2, { call: null, actor: "person", step: null }),
    at(3, "edit", 3, { ok: false }),
    at(4, "check", 4, { ok: true }),
    at(5, "check", 5, { denied: true, ok: false }),
    at(6, "decision", 6),
  ];
  const { saved, checked, decided } = laid(told([did("a", 0, 5)], { events }), 9).marks;
  expect([saved, checked, decided].map((marks) => marks.map(({ id }) => id))).toEqual([
    ...[[1, 2], [4], [6]],
  ]);
});

it("puts the rows by feature, by agent and by file", () => {
  const steps = [
    did("a", 0, 5),
    did("b", 0, 5, { feature: "g", owners: [B] }),
    madeStep("c", { feature: "h", minutes: 5 }),
  ];
  const events = [
    at(1, "edit", 1, { step: "b", call: B, files: ["x"], ...lines(3, 1) }),
    at(2, "edit", 2, { files: ["y", "x"], ...lines(9, 9) }),
    at(3, "edit", 3, { step: null, files: ["y"], ...lines(1, 0) }),
    at(4, "read", 4, { files: ["z"] }),
  ];
  const features = ["f", "g", "h", "empty"].map((id, order) => feature(id, { order }));
  const all = told(steps, { events, calls: both, of: { features } });
  const scene = sceneNow(all, min(6));
  const clips = clipsOf(all, scene);
  const shape = (groups: ReturnType<typeof rowsByFeature>) =>
    groups.map(({ id, rows }) => [
      id,
      rows.map(({ call, done, expected }) => [call, done.length, expected.length]),
    ]);
  expect(shape(rowsByFeature(clips, scene))).toEqual([
    ["f", [[A, 2, 0]]],
    ["g", [[B, 1, 0]]],
    ["h", [[A, 0, 1]]],
    ["empty", []],
    ["", [[A, 1, 0]]],
  ]);
  expect(shape(rowsByAgent(clips))).toEqual([
    ["claude-code", [[A, 3, 1]]],
    ["codex", [[B, 1, 0]]],
  ]);
  const files = rowsByFile(all, scene);
  expect(shape(files)).toEqual([
    [
      "x",
      [
        [B, 1, 0],
        [A, 1, 0],
      ],
    ],
    ["y", [[A, 1, 0]]],
  ]);
  // How many lines of each file an edit of two changed is not told.
  expect(files[0]!.rows.map(({ done }) => done[0]!.lines.added)).toEqual([3, 0]);
  expect(files[1]!.rows[0]!.done[0]!.lines.added).toBe(1);
});

it("shows an earlier moment without what came after it", () => {
  const events = [
    at(1, "edit", 1),
    at(2, "check", 3, { until: min(6), ok: true }),
    at(3, "edit", 7),
    waited(4, "a", 8, 12),
  ];
  const all = told([did("a", 0, 14, { minutes: 9 })], { events });
  const then = (minute: number) => clipsOf(all, scenePast(all, min(minute)));
  expect(spans(then(4).done)).toEqual([["work", "a", 1, null]]);
  expect(then(4).done[0]!.parts.at(-1)).toMatchObject({ kind: "check", ok: null, to: null });
  expect(then(4).expected).toMatchObject([{ id: "a", from: min(4), to: min(9) }]);
  expect(spans(then(9).done).at(-1)).toEqual(["wait", "a", 8, null]);
});

it("keeps the clips of a conversation in which nothing is new", () => {
  const events = [at(1, "edit", 1), at(2, "edit", 2, { step: "b", call: B })];
  const steps = [did("a", 0, null), did("b", 0, null, { owners: [B] })];
  const all = told(steps, { events, calls: both });
  const known = new Map();
  const before = clipsOf(all, sceneNow(all, min(3)), known);
  const more = { ...all, events: [...events, at(3, "edit", 3)] };
  const after = clipsOf(more, sceneNow(more, min(4)), known);
  expect(after.done[1]).toBe(before.done[1]);
  expect(after.done[0]).not.toBe(before.done[0]);
});

it("ends what goes on at a paired computer when that was read last, once it is away", () => {
  const steps = [did("a", 0, null), did("b", 0, null, { owners: [B] })];
  const events = [
    at(1, "check", 1, { until: null }),
    at(2, "edit", 2, { call: B, step: "b", files: ["x.ts"], ...lines(3, 0) }),
    at(3, "check", 3, { call: B, step: "b", until: null }),
  ];
  const to = (away: number | null, minute = 9) => {
    const all = told(steps, { events, calls: both, places: { [B]: nas(away) } });
    const scene = minute < 9 ? scenePast(all, min(minute)) : sceneNow(all, min(minute));
    return clipsOf(all, scene).done.map((clip) => [
      since(clip.to),
      ...clip.parts.map((part) => since(part.to)),
    ]);
  };
  expect(to(null)).toEqual([
    [null, null],
    [null, 3, null],
  ]);
  expect(to(7)).toEqual([
    [null, null],
    [7, 3, 7],
  ]);
  // Its clock is before the one of this computer: nothing ends before it began.
  expect(to(1)[1]).toEqual([3, 3, 3]);
  // At a moment before that it went on.
  expect(to(7, 5)[1]).toEqual([null, 3, null]);
  const all = told(steps, {
    events: [at(1, "edit", 2, { call: B, until: null, files: ["x.ts"] })],
    ...{ calls: both, places: { [B]: nas(7) } },
  });
  expect(since(rowsByFile(all, sceneNow(all, min(9)))[0]!.rows[0]!.done[0]!.to)).toBe(7);
});

it("keeps the number of a wait at a paired computer that is away, up to when that was read", () => {
  const all = told([did("a", 0, null, { owners: [B] })], {
    ...{ events: [waited(1, "a", 3, null, B)], requests: [asks("q", "a", 3, { call: B })] },
    ...{ calls: both, places: { [B]: nas(7) } },
  });
  expect(laid(all, 9).done).toMatchObject([
    { kind: "wait", from: min(3), to: min(7), request: "q", number: 1 },
  ]);
});
