import { describe, expect, it } from "vitest";
import type { AppEvent } from "../../../shared/app.ts";
import type { ExpectedClip, Part, RowGroup, SceneClip } from "../../scene/clips.ts";
import type { Scene, SceneCall, SceneStep } from "../../scene/types.ts";
import type { Place } from "../../state/far.ts";
import { awaysOf, doesOf, groupsOf, placesOf, within, type Known, type Piece } from "./pieces.ts";
import { MINUTE } from "./seen.ts";
import { pieceWords } from "./words.ts";

const at = (minute: number) => minute * MINUTE;
const NOW = 60;

const step = (id: string, more: Partial<SceneStep> = {}) =>
  ({
    ...{
      id,
      name: `step ${id}`,
      feature: "f",
      look: "doing",
      started: at(10),
      went: null,
      undone: null,
    },
    ...{ calls: ["one"], agents: ["codex"], ...more },
  }) as SceneStep;
const call = (id: string, more: Partial<SceneCall> = {}) =>
  ({
    ...{ id, title: `talk ${id}`, agent: "codex", state: "working", ended: null, ...more },
  }) as SceneCall;
const part = (kind: Part["kind"], from: number, to: number | null, ok: boolean | null = null) => ({
  ...{ kind, from: at(from), to: to === null ? null : at(to), ok, edits: [], lines: 0 },
});
const clip = (from: number, to: number | null, more: Partial<SceneClip> = {}): SceneClip => ({
  ...{ id: `${from}`, kind: "work", call: "one", step: "a", feature: "f", prompt: null },
  ...{ from: at(from), to: to === null ? null : at(to), parts: [part("read", from, to)] },
  ...{ lines: { added: 0, removed: 0 }, request: null, number: null, ...more },
});
const ahead = (id: string, from: number, to: number, more: Partial<ExpectedClip> = {}) =>
  ({
    ...{ id, feature: "f", call: "one", why: "todo", from: at(from), to: at(to) },
    ...{ request: null, isNew: false, ...more },
  }) as ExpectedClip;
const row = (id: string, done: SceneClip[], expected: ExpectedClip[] = []) => ({
  ...{ id, call: id, agent: "codex" as const, done, expected },
});
const known = (more: Partial<Known["scene"]> = {}, rest: Partial<Known> = {}): Known => ({
  scene: {
    at: at(NOW),
    steps: [step("a"), step("b")],
    calls: [call("one")],
    changed: null,
    ...more,
  },
  ...{ asked: () => null, aways: [], ...rest },
});
const lanes = (rows: RowGroup[], from: Known = known()) =>
  groupsOf(rows, from).map(({ lanes }) => lanes.map(({ pieces }) => pieces));
const only = (rows: RowGroup[], from?: Known) => lanes(rows, from)[0]![0]!;
/** From and to in minutes, to three places. */
const times = ({ from, to }: Piece) =>
  [from, to].map((time) => time && Math.round((time / MINUTE) * 1000) / 1000);

describe("what was done", () => {
  it("has the name of its step in the first clip of it alone", () => {
    const pieces = only([
      { id: "f", rows: [row("one", [clip(10, 20), clip(25, 30), clip(30, null, { step: "b" })])] },
    ]);
    expect(pieces.map(({ name, named }) => [name, named])).toEqual([
      ["step a", true],
      ["step a", false],
      ["step b", true],
    ]);
  });

  it("has it in every clip in the rows by file, where others lie between them", () => {
    const rows = [{ id: "a.ts", rows: [row("one", [clip(10, 20), clip(25, 30)])] }];
    const pieces = only(rows, known({}, { byFile: true }));
    expect(pieces.map(({ named, file }) => [named, file])).toEqual([
      ...[
        [true, "a.ts"],
        [true, "a.ts"],
      ],
    ]);
  });

  it("is called by its instruction, and by its conversation where nobody knows that", () => {
    const rows = [
      {
        id: "",
        rows: [row("one", [clip(1, 2, { step: null, prompt: 7 }), clip(3, 4, { step: null })])],
      },
    ];
    const asked = (prompt: number) => (prompt === 7 ? "Clean up" : null);
    expect(only(rows, known({}, { asked })).map(({ name }) => name)).toEqual([
      "Clean up",
      "talk one",
    ]);
  });

  it("has no clip for a word to the plan between two others", () => {
    const word = clip(20, 20, { step: "b", parts: [part("plan", 20, 20)] });
    const wait = clip(20, 25, { step: "b", kind: "wait", parts: [] });
    const pieces = only([
      { id: "f", rows: [row("one", [clip(10, 20), word, wait, clip(25, 30, { step: "b" })])] },
    ]);
    expect(pieces.map(({ look, named }) => [look, named])).toEqual([
      ["work", true],
      ["asked", false],
      ["work", true],
    ]);
    // Alone it is all there is to see.
    expect(only([{ id: "f", rows: [row("one", [word])] }])).toHaveLength(1);
  });

  it("is yellow while it waits, with the number of its request", () => {
    const own = clip(50, null, { kind: "wait", parts: [], request: "r", number: 2 });
    const pieces = only([{ id: "f", rows: [row("one", [own])] }]);
    expect(pieces.map(({ look, number }) => [look, number])).toEqual([["asks", 2]]);
  });

  it("is faint on a step that was dropped", () => {
    const steps = [step("a", { look: "dropped" })];
    expect(only([{ id: "f", rows: [row("one", [clip(1, 2)])] }], known({ steps }))[0]!.faint).toBe(
      true,
    );
  });

  it("is the same object while nothing changes", () => {
    const rows = [{ id: "f", rows: [row("one", [clip(10, 20)])] }];
    expect(only(rows)[0]).toBe(only(rows)[0]);
  });
});

describe("what is expected", () => {
  const one = (clips: ExpectedClip[], from?: Known) =>
    only([{ id: "f", rows: [row("one", [], clips)] }], from);

  it("stands a minute apart from now, or a third of what is left", () => {
    expect(times(one([ahead("a", NOW, 90, { why: "doing" })])[0]!)).toEqual([61, 90]);
    expect(times(one([ahead("a", NOW, 61.5, { why: "doing" })])[0]!)).toEqual([60.5, 61.5]);
    expect(times(one([ahead("a", NOW, 90, { why: "waiting" })])[0]!)).toEqual([60, 90]);
    expect(times(one([ahead("b", 70, 90)])[0]!)).toEqual([70, 90]);
  });

  it("is not drawn when next to nothing is left", () => {
    expect(one([ahead("a", NOW, 60.3, { why: "doing" })])).toEqual([]);
    expect(one([ahead("b", 70, 70.01)])).toEqual([]);
  });

  it("has a name and its minutes when it is to do, and none as the rest of a step", () => {
    const [rest, todo] = one([ahead("a", NOW, 90, { why: "doing" }), ahead("b", 90, 95)]);
    expect([rest!.named, rest!.minutes]).toEqual([false, null]);
    expect([todo!.named, todo!.minutes]).toEqual([true, at(5)]);
  });

  it("has the name of a step that only just began, whose clip has no room for it", () => {
    const steps = [step("a", { started: at(NOW - 1) })];
    const rows = [
      { id: "f", rows: [row("one", [clip(59, null)], [ahead("a", NOW, 90, { why: "doing" })])] },
    ];
    expect(only(rows, known({ steps })).map(({ named }) => named)).toEqual([false, true]);
  });

  it("says that it is held by a request, or new", () => {
    const [held, fresh] = one([
      ahead("a", 61, 70, { request: "r" }),
      ahead("b", 70, 80, { isNew: true }),
    ]);
    expect([held!.held, held!.isNew, fresh!.held, fresh!.isNew]).toEqual([
      true,
      false,
      false,
      true,
    ]);
  });

  it("says when an undo set its step back, and what was done before says nothing of it", () => {
    const steps = [step("a", { look: "todo", undone: at(50) }), step("b", { look: "todo" })];
    const clips = [ahead("a", 61, 70), ahead("b", 70, 80)];
    const pieces = only([{ id: "f", rows: [row("one", [clip(10, 20)], clips)] }], known({ steps }));
    expect(pieces.map(({ look, undone }) => [look, undone])).toEqual([
      ["work", null],
      ["ahead", at(50)],
      ["ahead", null],
    ]);
    const [done, back, plain] = pieces.map((piece) => pieceWords(piece, at(NOW)));
    expect(back).toMatch(/^step a, Undone \d\d:\d\d, to do again, Estimate, /);
    expect(done).not.toContain("Undone");
    expect(plain).not.toContain("Undone");
  });

  it("says whose it is where two of a group have one name", () => {
    const steps = [step("a", { name: "Same" }), step("b", { name: "Same" })];
    const rows = [
      {
        id: "f",
        rows: [row("one", [], [ahead("a", 61, 70)]), row("two", [], [ahead("b", 61, 70)])],
      },
    ];
    expect(
      lanes(rows, known({ steps }))
        .flat(2)
        .map(({ alike }) => alike),
    ).toEqual([true, true]);
  });
});

describe("what a conversation leaves", () => {
  it("is a bar where it ended, and a hatched time until it went on", () => {
    const calls = [call("one", { ended: { at: at(40) } } as Partial<SceneCall>)];
    const aways = [{ call: "one", from: at(20), to: at(25) }];
    const rows = [
      { id: "f", rows: [row("one", [clip(10, 20), clip(25, 40)], [ahead("b", 61, 70)])] },
    ];
    expect(only(rows, known({ calls }, { aways })).map(({ look }) => look)).toEqual([
      ...["work", "away", "work", "end", "ahead"],
    ]);
  });

  it("was away from its end to the next thing that is heard of it", () => {
    const event = (minute: number, kind: string, code = "event.x", own = "one") =>
      ({ call: own, at: at(minute), kind, text: { code } }) as unknown as AppEvent;
    const events = [
      event(1, "session", "event.session.start"),
      event(5, "session", "event.session.end"),
      event(6, "edit", "event.x", "two"),
      event(9, "session", "event.session.again"),
      event(12, "session", "event.session.end"),
    ];
    expect(awaysOf(events)).toEqual([{ call: "one", from: at(5), to: at(9) }]);
  });

  it("is the time of a step that was dropped, in a row of its own, until it is over", () => {
    const steps = [step("a", { look: "dropped", went: { at: at(50) } } as Partial<SceneStep>)];
    const changed = (end: number) =>
      ({
        ...{ at: at(50), added: [], end: { before: null, after: null } },
        dropped: [{ id: "a", name: "Gone", was: { call: "one", from: at(50), end: at(end) } }],
      }) as unknown as Scene["changed"];
    const rows = [{ id: "f", rows: [row("one", [clip(10, 20)])] }];
    const [, gone] = lanes(rows, known({ steps, changed: changed(70) }))[0]!;
    expect(gone!.map((piece) => [piece.look, piece.name, ...times(piece)])).toEqual([
      ["dropped", "Gone", 50, 70],
    ]);
    expect(lanes(rows, known({ steps, changed: changed(59) }))[0]).toHaveLength(1);
  });
});

describe("work on no step", () => {
  it("stands for itself, each conversation by its name", () => {
    const none = (id: string) => row(id, [clip(1, 2, { step: null, call: id })]);
    const groups = groupsOf([{ id: "", rows: [none("one"), none("two")] }], known());
    expect(groups.map(({ call, lanes }) => [call, lanes.length])).toEqual([
      ["one", 1],
      ["two", 1],
    ]);
  });
});

describe("what is seen of a row", () => {
  const pieces = only([
    {
      id: "f",
      rows: [row("one", [clip(1, 5), clip(10, 20), clip(30, null)], [ahead("b", 70, 80)])],
    },
  ]);
  const seen = (from: number, to: number) =>
    within(pieces, at(from), at(to), at(NOW)).map(({ from }) => from / MINUTE);

  it("is what touches the time between the edges", () => {
    expect(seen(0, 100)).toEqual([1, 10, 30, 70]);
    expect(seen(6, 9)).toEqual([]);
    expect(seen(4, 11)).toEqual([1, 10]);
    expect(seen(40, 50)).toEqual([30]);
    expect(seen(65, 75)).toEqual([70]);
  });
});

describe("what an agent does", () => {
  const scene = (state: string, look: string) =>
    ({
      ...{ calls: [call("one", { state } as Partial<SceneCall>)], plan: { state: "active" } },
      ...{
        steps: [step("a", { look } as Partial<SceneStep>)],
        end: { steps: { a: { call: "one" } } },
      },
    }) as unknown as Scene;
  const doing = (kind: Part["kind"], ok: boolean | null = null) => [
    clip(50, null, { parts: [part("read", 50, 55), part(kind, 55, null, ok)] }),
  ];

  it("is the last thing it began", () => {
    expect(doesOf("codex", scene("working", "doing"), doing("edit"))).toBe("edit");
    expect(doesOf("codex", scene("working", "doing"), doing("check", false))).toBe("failed");
    expect(doesOf("codex", scene("working", "doing"), doing("run"))).toBe("works");
  });

  it("is what holds it when it does nothing", () => {
    expect(doesOf("codex", scene("waiting", "waiting"), [])).toBe("waits");
    expect(doesOf("codex", scene("ended", "stopped"), [])).toBe("stopped");
    expect(doesOf("codex", scene("idle", "todo"), [])).toBe("turn");
    expect(doesOf("codex", scene("idle", "done"), [])).toBe("done");
  });
});

describe("what a paired computer has", () => {
  const nas = (away: number | null = null, more: Partial<Place> = {}): Place => ({
    ...{ computer: "h-1", name: "nas", project: "far", away, ...more },
  });
  const rows = [
    {
      id: "f",
      rows: [row("one", [clip(10, 20)]), row("far", [clip(12, 30)], [ahead("b", 61, 70)])],
    },
  ];
  const clips = rows[0]!.rows[1]!.done;
  const at60 = (place?: Place) =>
    known({ calls: [call("one"), call("far", place ? { place } : {})] });

  it("has its place in each of its pieces, and what is here has none", () => {
    const place = nas();
    const [here, there] = lanes(rows, at60(place))[0]!;
    expect(here!.map((piece) => piece.place)).toEqual([undefined]);
    expect(there!.map((piece) => [piece.look, piece.place])).toEqual([
      ["work", place],
      ["ahead", place],
    ]);
  });

  it("is drawn again when its computer goes away, also where the clip is the same", () => {
    const [before] = lanes(rows, at60(nas()))[0]![1]!;
    const [same] = lanes(rows, at60(nas()))[0]![1]!;
    const away = nas(at(40));
    const [after] = lanes(rows, at60(away))[0]![1]!;
    expect(before!.to).toBe(clips[0]!.to);
    expect(same!.place).toEqual(before!.place);
    expect(after).not.toBe(before);
    expect(after!.place).toBe(away);
  });

  it("still waits when its computer went away, up to when that was read", () => {
    const asks = clip(20, 40, { kind: "wait", parts: [], number: 2, request: "q" });
    const asked = clip(41, 42, { kind: "wait", parts: [] });
    const [first, second] = only([{ id: "f", rows: [row("one", [asks, asked])] }]);
    expect([first!.look, first!.number]).toEqual(["asks", 2]);
    expect(second!.look).toBe("asked");
  });

  it("names each paired computer of a group once", () => {
    const calls = [
      call("one"),
      call("far", { place: nas() }),
      call("too", { place: nas(null, { project: "other folder" }) }),
      call("more", { place: nas(null, { computer: "h-2", name: "studio" }) }),
    ];
    const of = (...ids: string[]) =>
      placesOf(
        ids.map((id) => ({ id })),
        calls,
      ).map(({ name }) => name);
    expect(of("one", "")).toEqual([]);
    expect(of("one", "far", "too", "more")).toEqual(["nas", "studio"]);
  });

  it("does not say what an agent does where nobody hears of it", () => {
    const scene = (calls: SceneCall[]) =>
      ({ calls, steps: [], end: null, plan: { state: "active" } }) as unknown as Scene;
    const away = call("far", { place: nas(at(40)) });
    expect(doesOf("codex", scene([away]), [])).toBe("silent");
    expect(doesOf("codex", scene([away, call("one", { state: "waiting" })]), [])).toBe("waits");
    expect(doesOf("codex", scene([call("far", { place: nas() })]), [])).toBe("works");
  });

  it("says its computer in the words of a clip, and since when that is not heard of", () => {
    const [here, there] = lanes(rows, at60(nas()))[0]!;
    const [away] = lanes(rows, at60(nas(at(40))))[0]![1]!;
    expect(pieceWords(here![0]!, 0)).not.toContain("nas");
    expect(pieceWords(there![0]!, 0)).toMatch(/^step a, On nas, /);
    expect(pieceWords(away!, 0)).toContain("nas is not connected now.");
  });
});
