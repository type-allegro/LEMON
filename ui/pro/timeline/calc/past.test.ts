import { describe, expect, it } from "vitest";
import type { AppEvent } from "../../../../shared/app.ts";
import { endOf, endsOf } from "./events.ts";
import { MINUTE, NOON, made, madeCall, madePlan, madeProject, madeStep } from "./madeEvents.ts";
import { build } from "./model.ts";
import { pastAt } from "./past.ts";

const min = (minutes: number) => NOON + minutes * MINUTE;
const B = { call: "codex/b", actor: "codex", prompt: 2 } as const;
const events: AppEvent[] = [
  made(1, "prompt", min(0)),
  made(2, "prompt", min(0), B),
  made(3, "read", min(1), { files: ["a.ts"] }),
  made(4, "read", min(2), { files: ["b.ts"] }),
  made(5, "edit", min(2), { ...B, files: ["c.ts"] }),
  made(6, "check", min(3), { ...B, until: min(5), ok: false }),
  made(7, "wait", min(4), { step: "a", until: min(9) }),
  made(8, "check", min(6), { ...B, until: min(7), ok: true }),
  made(9, "edit", min(10), { files: ["b.ts", "d.ts"] }),
  made(10, "edit", min(11), { files: ["b.ts"] }),
  made(11, "edit", min(12), { ...B, files: ["x.ts"], ok: false }),
  made(12, "edit", min(13), { call: null, prompt: null, actor: "person", files: ["c.ts"] }),
];
const plan = madePlan(
  [
    madeStep("a", { state: "done", started: min(3), ended: min(12) }),
    madeStep("b", { state: "doing", started: min(8) }),
    madeStep("late", { reason: { kind: "added", text: "", at: min(6), conversation: "" } }),
    madeStep("cut", {
      state: "dropped",
      reason: { kind: "dropped", text: "", at: min(9), conversation: "" },
    }),
  ],
  { created: min(1) },
);
const calls = [madeCall("claude-code/a"), madeCall("codex/b")];
const past = (at: number) => pastAt(build(events, plan, calls), min(at));
const steps = (at: number) => Object.fromEntries(past(at).steps.map((s) => [s.id, s.state]));

describe("an earlier time (section 12.9)", () => {
  it("tells who worked on which file, and since when", () => {
    expect(past(2.5).files).toMatchObject([
      { path: "b.ts", who: "claude-code", kind: "read", since: min(1), at: min(2), going: false },
      { path: "c.ts", who: "codex", kind: "edit", since: min(2) },
    ]);
    const running = made(3, "edit", min(1), { files: ["a.ts"], until: null });
    expect(pastAt(build([running], null, []), min(9)).files).toMatchObject([{ going: true }]);
  });

  it("leaves out a conversation that had ended its work", () => {
    const more = [...events, made(20, "read", min(60), { files: ["z.ts"], prompt: 19 })];
    const files = (at: number) =>
      pastAt(build(more, plan, calls), min(at)).files.map((file) => file.path);
    expect(files(12)).toContain("b.ts");
    // Its next instruction came an hour later: at minute 30 nobody was at work.
    expect(files(30)).toEqual([]);
  });

  it("tells what waited and how the last checks ended", () => {
    expect(past(3.9).waiting).toEqual([]);
    expect(past(4).waiting.map((event) => event.id)).toEqual([7]);
    expect(past(9).waiting).toEqual([]);
    expect(past(4).checks).toBeNull();
    expect(past(5).checks!.id).toBe(6);
    expect(past(30).checks!.id).toBe(8);
  });

  it("leaves out the checks of an agent in its copy, not those of the merged result", () => {
    const copied = [calls[0]!, { ...calls[1]!, run: "run-1" }];
    const more = [...events, made(20, "check", min(20), { call: null, actor: "other", ok: true })];
    const checks = (at: number) => pastAt(build(more, plan, copied), min(at)).checks;
    expect(checks(19)).toBeNull();
    expect(checks(30)!.id).toBe(20);
  });

  it("leaves out a check that was not let run", () => {
    const refused = made(20, "check", min(20), { ...B, ok: false, denied: true });
    expect(pastAt(build([...events, refused], plan, calls), min(30)).checks!.id).toBe(8);
    expect(pastAt(build([refused], plan, calls), min(30)).checks).toBeNull();
  });

  it("has the plan as it was", () => {
    expect(steps(0.5)).toEqual({});
    expect(steps(2)).toEqual({ a: "todo", b: "todo", cut: "todo" });
    expect(steps(5)).toEqual({ a: "waiting", b: "todo", cut: "todo" });
    expect(steps(9)).toEqual({ a: "doing", b: "doing", late: "todo", cut: "dropped" });
    expect(steps(12)).toEqual({ a: "done", b: "doing", late: "todo", cut: "dropped" });
  });

  it("a result of several steps waits at the one its agents were on last", () => {
    const own = { ...B, prompt: 2 };
    const more = [
      ...events.filter(({ id }) => id !== 7),
      made(21, "edit", min(9), { ...own, step: "a" }),
      made(22, "check", min(10), { ...own, step: "b" }),
      made(23, "wait", min(11), { call: null, prompt: 2, actor: "other", until: min(20) }),
      made(24, "edit", min(12), { ...own, step: "a" }),
    ].sort((a, b) => a.at - b.at);
    const then = Object.fromEntries(
      pastAt(build(more, plan, calls), min(11)).steps.map(({ id, state }) => [id, state]),
    );
    expect([then["a"], then["b"]]).toEqual(["doing", "waiting"]);
  });

  it("tells the files of then from those of now", () => {
    const one = (id: number, at: number, created: string[], deleted: string[]) =>
      made(id, "edit", min(at), { files: [...created, ...deleted], created, deleted });
    const model = build(
      [
        one(1, 1, ["a.ts"], []),
        one(2, 5, ["b.ts"], ["old.ts"]),
        one(3, 7, [], ["b.ts"]),
        one(4, 9, ["old.ts"], ["a.ts"]),
      ],
      null,
      [],
    );
    const then = (at: number) => {
      const { notYet, gone } = pastAt(model, min(at));
      return { notYet: [...notYet.keys()], gone };
    };
    expect(then(0)).toEqual({ notYet: ["a.ts", "b.ts"], gone: ["old.ts"] });
    expect(then(1)).toEqual({ notYet: ["b.ts"], gone: ["old.ts", "a.ts"] });
    expect(then(6)).toEqual({ notYet: ["old.ts"], gone: ["b.ts", "a.ts"] });
    expect(then(9)).toEqual({ notYet: [], gone: [] });
  });

  it("lists each file that changed since once, by its last change", () => {
    expect(past(3).changed.map(({ path, at, who }) => [path, (at - NOON) / MINUTE, who])).toEqual([
      ["d.ts", 10, "claude-code"],
      ["b.ts", 11, "claude-code"],
      ["c.ts", 13, "person"],
    ]);
    // An event of the very moment had happened, and a later change of the same file counts then.
    expect(past(10).changed.map(({ path, event }) => [path, event])).toEqual([
      ["b.ts", 10],
      ["c.ts", 12],
    ]);
  });

  it("names the task of a change", () => {
    const model = build(
      [
        made(1, "edit", min(1), { files: ["a.ts"], step: "a" }),
        made(2, "edit", min(2), { files: ["b.ts"], prompt: 7 }),
        made(3, "edit", min(3), { files: ["c.ts"], call: null, prompt: null, actor: "person" }),
      ],
      plan,
      calls,
    );
    expect(pastAt(model, min(0)).changed.map(({ task }) => task)).toEqual([
      "step:a",
      "prompt:7",
      "own",
    ]);
  });
});

describe("work in copies at an earlier time (section 12.9)", () => {
  const COPY = { call: "codex/copy", actor: "codex", prompt: 20 } as const;
  const LEMON = { call: null, actor: "other", prompt: 20 } as const;
  const both = [...calls, madeCall("codex/copy", { origin: "app", run: "run-1" })];
  const merge = (id: number, at: number, ok: boolean | null) =>
    made(id, "merge", min(at), { ...LEMON, files: ["a.ts", "new.ts"], created: ["new.ts"], ok });
  const work = [
    made(20, "prompt", min(1), COPY),
    made(21, "edit", min(2), { ...COPY, files: ["a.ts"] }),
    made(22, "edit", min(4), { ...COPY, files: ["a.ts", "new.ts"], created: ["new.ts"] }),
    made(23, "edit", min(5), { ...COPY, files: ["tried.ts"], created: ["tried.ts"] }),
  ];
  const then = (events: AppEvent[], at: number) => pastAt(build(events, null, both), min(at));
  const changed = (events: AppEvent[], at: number) =>
    then(events, at).changed.map(({ path, at }) => [path, (at - NOON) / MINUTE]);

  it("a change counts from the moment the result was applied", () => {
    const events = [...work, merge(24, 6, null), merge(25, 9, true)];
    expect(changed(events, 1)).toEqual([
      ["a.ts", 9],
      ["new.ts", 9],
    ]);
    // It was made before and applied after.
    expect(changed(events, 7)).toEqual([
      ["a.ts", 9],
      ["new.ts", 9],
    ]);
    expect(changed(events, 9)).toEqual([]);
    expect([...then(events, 7).notYet.keys()]).toEqual(["new.ts"]);
    expect([...then(events, 9).notYet.keys()]).toEqual([]);
  });

  it("what was thrown away with its copy never counts", () => {
    for (const events of [work, [...work, merge(24, 6, null)], [...work, merge(24, 6, false)]]) {
      expect(changed(events, 1)).toEqual([]);
      expect([...then(events, 1).notYet.keys()]).toEqual([]);
    }
  });

  it("a file that a command made was not there before", () => {
    const run = (id: number, at: number, more: Partial<AppEvent>) =>
      made(id, "run", min(at), { files: ["out.txt"], created: ["out.txt"], ...more });
    expect([...then([run(1, 5, {})], 1).notYet.keys()]).toEqual(["out.txt"]);
    expect([...then([run(1, 5, COPY)], 1).notYet.keys()]).toEqual([]);
  });

  it("the agent is at its file all the same", () => {
    expect(then(work, 4).files.map(({ path, who }) => [path, who])).toEqual([
      ["a.ts", "codex"],
      ["new.ts", "codex"],
    ]);
  });
});

describe("any moment of a long day", () => {
  const { events, plan: long, calls: all, now } = madeProject(7, 2000, 30, 1500);
  const copied = all.map((call, i) => ({ ...call, run: i % 4 === 0 ? `run-${i}` : null }));
  const model = build(events, long, copied);
  const ends = endsOf(copied);
  const inCopy = new Set(copied.flatMap(({ id, run }) => (run === null ? [] : [id])));
  const moments = Array.from({ length: 40 }, (_, i) => events[i * 50]!.at + (i % 3) * 1000);

  it("tells the same as reading every event before it", () => {
    for (const at of moments) {
      const { waiting, checks } = pastAt(model, at);
      const before = events.filter((event) => event.at <= at);
      expect(waiting).toEqual(
        before.filter((event) => event.kind === "wait" && endOf(event, ends) > at),
      );
      const ended = before.filter(
        (event) =>
          event.kind === "check" &&
          event.ok !== null &&
          !inCopy.has(event.call ?? "") &&
          endOf(event, ends) <= at,
      );
      const last = Math.max(...ended.map((event) => endOf(event, ends)));
      expect(checks && endOf(checks, ends)).toBe(ended.length > 0 ? last : null);
    }
  });

  it("tells the same of the files as reading every event after it", () => {
    const changes = events.filter(
      ({ kind, ok, call }) =>
        (kind === "merge" && ok === true) ||
        ((kind === "edit" || kind === "undo") && ok !== false && !inCopy.has(call ?? "")),
    );
    for (const at of moments) {
      const last = new Map<string, number>();
      const since = changes.filter((event) => event.at > at);
      for (const { files, id } of since)
        for (const path of files) {
          last.delete(path);
          last.set(path, id);
        }
      const { changed, next } = pastAt(model, at);
      expect(changed.map(({ path, event }) => [path, event])).toEqual([...last]);
      expect(next).toBe(since.find(({ files }) => files.length > 0)?.at ?? null);
    }
    expect(now).toBeGreaterThan(moments.at(-1)!);
  });
});

it("says which files were there with the same lists until one comes or goes (section 17)", () => {
  const model = build(
    [
      made(1, "edit", min(1), { files: ["a.ts"], created: ["a.ts"] }),
      made(2, "read", min(5), { files: ["a.ts"] }),
      made(3, "edit", min(9), { files: ["b.ts"], deleted: ["b.ts"] }),
    ],
    null,
    calls,
  );
  const [first, next, later] = [2, 6, 10].map((at) => pastAt(model, min(at)));
  expect(next!.gone).toEqual(["b.ts"]);
  expect(next!.gone).toBe(first!.gone);
  expect(next!.notYet).toBe(first!.notYet);
  expect(later!.gone).toEqual([]);
});
