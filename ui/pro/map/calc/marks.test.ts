import { describe, expect, it } from "vitest";
import type { AppEvent, AppRequest, Call } from "../../../../shared/app.ts";
import {
  activityOf,
  activityThen,
  checkOf,
  marksOf,
  matters,
  nextFiles,
  sumOf,
  tintOf,
  weight,
  type Layer,
} from "./marks.ts";
import type { FileMark, Work } from "./types.ts";

let id = 0;
const event = (
  call: string,
  actor: string,
  kind: AppEvent["kind"],
  at: number,
  files: string[],
  until: number | null = null,
): AppEvent => ({ id: ++id, call, actor, kind, at, until, files }) as unknown as AppEvent;
const call = (name: string, state: Call["state"]) => ({ id: name, state }) as Call;
const request = (of: string, at: number, files: string[], state = "open") =>
  ({
    id: `r${at}`,
    call: of,
    at,
    state,
    detail: { kind: "tool", files: files.map((path) => ({ path })) },
  }) as unknown as AppRequest;
const working = (kind: Work["kind"], who: Work["who"] = ["codex"]): Work => ({
  kind,
  who,
  since: 1,
  until: null,
});
const mark = (more: Partial<FileMark> = {}): FileMark => ({
  work: null,
  next: false,
  change: null,
  check: null,
  reach: null,
  later: null,
  ...more,
});

describe("activityOf", () => {
  it("has a conversation at the files of its newest event, since the first of that kind", () => {
    const events = [
      event("a", "codex", "read", 10, ["x.ts"]),
      event("a", "codex", "edit", 20, ["y.ts"], 21),
      event("a", "codex", "edit", 30, ["y.ts"], 31),
    ];
    const out = activityOf({ calls: [call("a", "working")], requests: [] }, events);
    expect([...out]).toEqual([["y.ts", { kind: "edit", who: ["codex"], since: 20, until: null }]]);
  });
  it("says that a file waits while a request of its conversation is open", () => {
    const events = [event("a", "claude-code", "edit", 20, ["y.ts", "z.ts"])];
    const state = { calls: [call("a", "waiting")], requests: [request("a", 25, ["package.json"])] };
    expect(activityOf(state, events).get("y.ts")).toMatchObject({ kind: "wait", since: 25 });
    const answered = { ...state, requests: [request("a", 25, ["package.json"], "allowed")] };
    expect(activityOf(answered, events).get("y.ts")).toMatchObject({ kind: "edit" });
  });
  it("lets a file be while its conversation asks and goes on", () => {
    const events = [event("a", "codex", "edit", 20, ["y.ts"])];
    const aside = { ...request("a", 25, []), goesOn: true as const, detail: { kind: "question" } };
    const state = { calls: [call("a", "working")], requests: [aside as unknown as AppRequest] };
    expect(activityOf(state, events).get("y.ts")).toMatchObject({ kind: "edit", since: 20 });
  });
  it("names both agents at one file, and what waits before what goes on", () => {
    const events = [
      event("a", "codex", "edit", 10, ["y.ts"]),
      event("b", "claude-code", "edit", 20, ["y.ts"]),
    ];
    const state = {
      calls: [call("a", "working"), call("b", "waiting")],
      requests: [request("b", 30, [])],
    };
    const work = activityOf(state, events).get("y.ts")!;
    expect(work.kind).toBe("wait");
    expect([...work.who].sort()).toEqual(["claude-code", "codex"]);
  });
  it("shows nobody whose conversation rests or is not known", () => {
    const events = [
      event("a", "codex", "edit", 10, ["y.ts"]),
      event("b", "codex", "edit", 11, ["z.ts"]),
    ];
    expect(activityOf({ calls: [call("a", "ended")], requests: [] }, events).size).toBe(0);
  });
});

describe("nextFiles", () => {
  it("has the files of open requests only", () => {
    const requests = [request("a", 1, ["a.json"]), request("a", 2, ["b.json"], "denied")];
    expect([...nextFiles({ requests })]).toEqual(["a.json"]);
  });
});

describe("marksOf", () => {
  const all = {
    activity: new Map([["a.ts", working("edit")]]),
    next: new Set(["b.ts"]),
    changes: [{ path: "a.ts", status: "modified" as const, added: 2, removed: 1 }],
    graph: {
      checks: { nodes: [{ node: "f:c.ts", state: "failed", at: 5 }], tests: [] },
    } as never,
    reach: {
      start: "a.ts",
      direct: new Map([["b.ts", ["read"]]]),
      indirect: new Set(["c.ts"]),
      functions: [],
    },
  };
  const of = (...layers: Layer[]) => marksOf({ ...all, layers: new Set(layers) });
  it("shows only what is switched on", () => {
    expect(of().size).toBe(0);
    expect(of("activity").get("a.ts")).toEqual(mark({ work: working("edit") }));
    expect(of("activity").get("b.ts")).toEqual(mark({ next: true }));
    expect(of("changes").get("a.ts")!.change).toEqual({ status: "modified", added: 2, removed: 1 });
    expect(of("checks").get("c.ts")!.check).toEqual({ state: "failed", at: 5 });
    expect(of("reach").get("a.ts")!.reach!.how).toBe("start");
    expect(of("reach").get("b.ts")!.reach).toEqual({ how: "direct", names: ["read"] });
    expect(of("reach").get("c.ts")!.reach!.how).toBe("indirect");
  });
});

describe("what a square, a card and a heading make of it", () => {
  it("has one colour: what waits, who works, two of them, the request, the check, the change", () => {
    const change = { status: "modified", added: 1, removed: 0 } as const;
    expect(tintOf(mark({ work: working("wait"), change }))).toBe("wait");
    expect(tintOf(mark({ work: working("edit"), change }))).toBe("codex");
    expect(tintOf(mark({ work: working("edit", ["codex", "cursor"]) }))).toBe("both");
    expect(tintOf(mark({ next: true, change }))).toBe("next");
    expect(tintOf(mark({ check: { state: "stale", at: 1 }, change }))).toBe("stale");
    expect(tintOf(mark({ change }))).toBe("changed");
    expect(tintOf(mark())).toBeNull();
  });
  it("adds up what the files say", () => {
    const marks = new Map([
      ["a", mark({ change: { status: "added", added: 3, removed: 0 }, work: working("wait") })],
      ["b", mark({ change: { status: "modified", added: 1, removed: 4 }, next: true })],
      ["c", mark({ check: { state: "failed", at: 1 } })],
    ]);
    const sum = sumOf(["a", "b", "c", "d"], marks);
    expect(sum).toMatchObject({ files: 4, changed: 2, added: 4, removed: 4, waiting: 1, next: 1 });
    expect(checkOf(sum)).toBe("failed");
    expect(checkOf(sumOf(["d"], marks))).toBeNull();
  });
  it("lists a waiting file before one that only changed, and not one with a passed check", () => {
    const changed = mark({ change: { status: "modified", added: 1, removed: 0 } });
    expect(weight(mark({ work: working("wait") }), false)).toBeLessThan(weight(changed, false));
    expect(matters(changed)).toBe(true);
    expect(matters(mark({ check: { state: "passed", at: 1 } }))).toBe(false);
    expect(matters(undefined)).toBe(false);
  });
});

describe("what a conversation does and where (section 12.3)", () => {
  const atWork = (...calls: Partial<Call>[]) => ({
    calls: calls.map((one) => ({ run: null, state: "working", ...one })) as Call[],
    requests: [] as AppRequest[],
  });

  it("does its newest work at the file it named last, also when that work names none", () => {
    const events = [
      event("a", "claude-code", "edit", 1_000, ["a.ts"], 1_000),
      event("a", "claude-code", "read", 400_000, ["b.ts"], 400_000),
      event("a", "claude-code", "check", 500_000, []),
    ];
    expect([...activityOf(atWork({ id: "a" }), events)]).toEqual([
      ["b.ts", { kind: "check", who: ["claude-code"], since: 500_000, until: null }],
    ]);
  });
  it("counts the minutes from the beginning of the clip, which a look at another file parts not", () => {
    const events = [
      event("a", "codex", "edit", 10_000, ["a.ts"], 10_000),
      event("a", "codex", "read", 20_000, ["b.ts"], 20_000),
      event("a", "codex", "edit", 30_000, ["c.ts"], 30_000),
    ];
    expect(activityOf(atWork({ id: "a" }), events).get("c.ts")).toMatchObject({
      kind: "edit",
      since: 10_000,
    });
  });
  it("does not say that it waits when nothing is asked any more", () => {
    const events = [
      event("a", "codex", "edit", 10_000, ["a.ts"], 10_000),
      event("a", "codex", "wait", 20_000, [], 30_000),
    ];
    expect(activityOf(atWork({ id: "a" }), events).get("a.ts")!.kind).toBe("edit");
  });
  it("names the agents in the order of their calls, not of their events", () => {
    const events = [
      event("b", "claude-code", "edit", 10, ["y.ts"]),
      event("a", "codex", "edit", 20, ["y.ts"]),
    ];
    const both = atWork({ id: "b", called: 9 }, { id: "a", called: 5 });
    expect(activityOf(both, events).get("y.ts")!.who).toEqual(["codex", "claude-code"]);
    const together = atWork({ id: "b", called: 5 }, { id: "a", called: 5 });
    expect(activityOf(together, events).get("y.ts")!.who).toEqual(["claude-code", "codex"]);
  });
  it("tells two agents that have a copy each from two in one folder", () => {
    const events = [
      event("a", "codex", "edit", 10, ["y.ts"]),
      event("b", "claude-code", "edit", 20, ["y.ts"]),
    ];
    const at = (a: string | null, b: string | null) =>
      activityOf(atWork({ id: "a", run: a }, { id: "b", run: b }), events).get("y.ts")!.copies;
    expect(at("r", "r")).toBe(true);
    expect(at("r", null)).toBeFalsy();
    expect(at(null, null)).toBeFalsy();
    const alone = activityOf(atWork({ id: "a", run: "r" }), events).get("y.ts")!;
    expect(alone.copies).toBeFalsy();
  });
});

describe("where a request about copies waits (section 12.3)", () => {
  const asked = (more: object, detail: object) =>
    ({
      id: "q",
      call: null,
      at: 90,
      state: "open",
      agent: "claude-code",
      ...more,
      detail,
    }) as unknown as AppRequest;
  const calls = [
    { id: "a", state: "waiting", run: "r", agent: "codex" },
    { id: "b", state: "waiting", run: "r", agent: "claude-code" },
    { id: "c", state: "working", run: null, agent: "claude-code" },
  ] as Call[];
  const events = [
    event("a", "codex", "edit", 10, ["one.ts"]),
    event("b", "claude-code", "edit", 20, ["two.ts"]),
    event("c", "claude-code", "edit", 30, ["three.ts"]),
  ];

  it("has all agents of a conflict at its file, in the order of their calls, and nowhere else", () => {
    const conflict = asked(
      { agents: ["claude-code", "codex"] },
      { kind: "conflict", run: "r", path: "y.ts", sides: [] },
    );
    const out = activityOf({ calls, requests: [conflict] }, events);
    expect(out.get("y.ts")).toEqual({
      kind: "wait",
      who: ["codex", "claude-code"],
      since: 90,
      until: null,
    });
    expect([...out.keys()].sort()).toEqual(["three.ts", "y.ts"]);
  });
  it("asks at the first file whether to apply", () => {
    const files = [{ path: "src/a.ts" }, { path: "src/b.ts" }];
    const apply = asked({ agent: "codex" }, { kind: "apply", run: "r", files });
    const out = activityOf({ calls, requests: [apply] }, events);
    expect(out.get("src/a.ts")).toMatchObject({ kind: "apply", who: ["codex"], since: 90 });
    expect(out.has("src/b.ts")).toBe(false);
    expect(out.has("one.ts")).toBe(false);
    expect(tintOf(mark({ work: out.get("src/a.ts")! }))).toBe("wait");
    expect(
      sumOf(["src/a.ts"], marksOf({ layers: new Set(["activity"]), activity: out })),
    ).toMatchObject({ waiting: 1, working: 0 });
  });
  it("shows a request that has ended nowhere", () => {
    const ended = asked(
      { state: "ended" },
      { kind: "conflict", run: "r", path: "y.ts", sides: [] },
    );
    expect(activityOf({ calls, requests: [ended] }, events).has("y.ts")).toBe(false);
  });
});

describe("activityThen", () => {
  const file = (path: string, who: string, call: string | null, more: object = {}) => ({
    ...{ path, who, call, subagent: null, kind: "edit" as const, since: 5, at: 8, going: true },
    ...more,
  });
  const calls = [
    { id: "a", run: "r", agent: "codex" },
    { id: "b", run: "r", agent: "claude-code" },
  ] as Call[];
  const then = (files: object[], waiting: AppEvent[] = [], events: AppEvent[] = []) =>
    activityThen({ files, waiting } as never, { calls, events });

  it("says what goes on and what had ended by then", () => {
    const out = then([
      file("x.ts", "codex", "a"),
      file("z.ts", "claude-code", "b", { kind: "read", going: false }),
    ]);
    expect(out.get("x.ts")).toEqual({
      ...{ kind: "edit", who: ["codex"], since: 5, until: null },
    });
    expect(out.get("z.ts")).toMatchObject({ kind: "read", until: 8 });
  });
  it("has two agents in the order of their calls, each in a copy", () => {
    const out = then([file("x.ts", "claude-code", "b"), file("x.ts", "codex", "a", { since: 2 })]);
    expect(out.get("x.ts")).toMatchObject({
      who: ["codex", "claude-code"],
      since: 2,
      copies: true,
    });
  });
  it("leaves out what is no agent", () => {
    expect(then([file("x.ts", "person", null), file("y.ts", "other", null)]).size).toBe(0);
  });
  it("lets a conversation wait where it was at work", () => {
    const wait = event("a", "codex", "wait", 7, []);
    const out = then([file("x.ts", "codex", "a"), file("y.ts", "claude-code", "b")], [wait]);
    expect(out.get("x.ts")).toMatchObject({ kind: "wait", since: 7, until: null });
    expect(out.get("y.ts")!.kind).toBe("edit");
  });
  it("lets all agents of a Run wait at the file its merge stopped at", () => {
    const of = (more: object) => ({ call: null, step: "s", prompt: null, files: [], ...more });
    const events = [
      of({ id: 1, kind: "edit", at: 3, files: ["x.ts"], actor: "codex", call: "a" }),
      of({ id: 2, kind: "edit", at: 4, files: ["z.ts"], actor: "claude-code", call: "b" }),
      of({ id: 3, kind: "merge", at: 5, files: ["y.ts"], actor: "other" }),
      of({ id: 4, kind: "wait", at: 6, actor: "other" }),
    ] as unknown as AppEvent[];
    const files = [file("x.ts", "codex", "a"), file("z.ts", "claude-code", "b")];
    const out = then(files, [events[3]!], events);
    expect([...out]).toEqual([
      [
        "y.ts",
        {
          ...{ kind: "wait", who: ["codex", "claude-code"], since: 6, until: null },
        },
      ],
    ]);
  });
});
