// Which conversation the tab `Conversation` is about, and what it leads to (docs/inside.md section 3).
import { describe, expect, it } from "vitest";
import type { AppRequest, Call } from "../../../shared/app.ts";
import type { CodeRun, CodeRunAgent } from "../../../shared/coderun.ts";
import { made, min } from "../../scene/testing.ts";
import { call, request } from "../../state/testing.ts";
import type { FileChange } from "../bench/files.ts";
import {
  beganWith,
  changeOf,
  chosenIn,
  fileOf,
  goesOnIn,
  listed,
  partIn,
  resultOf,
} from "./calc.ts";

const over = (at: number): Partial<Call> => ({ state: "ended", ended: { at, how: "closed" } });
const app = (id: string, session: number, more: Partial<Call> = {}): Call =>
  call(id, { origin: "app", run: "r", session, ...more });
const ids = (calls: readonly Call[]) => calls.map(({ id }) => id);

const agent = (letter: string, session: number | null, tool: CodeRunAgent["tool"] = "codex") =>
  ({ letter, session, tool, branch: `lemonade/copy-${letter}` }) as CodeRunAgent;
const run = (more: Partial<CodeRun> = {}): CodeRun =>
  ({
    ...{ id: "r", agents: [agent("a", 1), agent("b", 2)], successor: null, applied: null },
    ...more,
  }) as CodeRun;

describe("the conversation on screen", () => {
  const first = call("codex/1", { called: 1 });
  const second = call("codex/2", { called: 2 });

  it("is the one that was chosen, else the one that is followed", () => {
    expect(chosenIn([second, first], "codex/2")).toBe(second);
    expect(chosenIn([second, first], null)).toBe(first);
    // It was forgotten since.
    expect(chosenIn([second, first], "codex/gone")).toBe(first);
  });

  it("is work that was started in the app where nothing was called", () => {
    const ended = app("codex/3", 1, { called: 3, ...over(9) });
    const lives = app("codex/4", 2, { called: 1 });
    expect(chosenIn([ended, lives], null)).toBe(lives);
    expect(chosenIn([ended], null)).toBe(ended);
    expect(chosenIn([], null)).toBeNull();
  });
});

describe("the menu", () => {
  it("has those that live as they came, then the one that ended last", () => {
    const calls = [
      call("codex/old", { called: 1, ...over(5) }),
      call("codex/late", { called: 4 }),
      call("codex/new", { called: 2, ...over(8) }),
      call("codex/early", { called: 3 }),
    ];
    expect(ids(listed(calls, []))).toEqual(["codex/early", "codex/late", "codex/new", "codex/old"]);
  });

  it("has the newest conversation of each agent of a Run", () => {
    // The host gives the last call first.
    const calls = [
      app("codex/a2", 3, { called: 5 }),
      app("codex/b", 2, { called: 2 }),
      app("codex/a", 1, { called: 1, ...over(4) }),
    ];
    const runs = [run({ agents: [agent("a", 3), agent("b", 2)] })];
    expect(ids(listed(calls, runs))).toEqual(["codex/b", "codex/a2"]);
  });
});

describe("work in copies", () => {
  it("knows the copy of the conversation, and all copies that go with it", () => {
    const calls = [app("codex/b", 2), app("codex/a", 1)];
    const { part, copies } = partIn(calls, [run()], calls[0]!);
    expect([part?.letter, part?.copy, copies]).toEqual(["b", "copy-b", ["copy-a", "copy-b"]]);
    const own = call("codex/x");
    expect(partIn([own], [run()], own)).toEqual({ part: null, copies: [] });
  });

  it("goes on in the conversation that began in the place of another", () => {
    const old = app("claude-code/a", 1, { agent: "claude-code", ...over(4) });
    const next = app("claude-code/a2", 3, { agent: "claude-code", called: 5 });
    const other = app("codex/b", 2);
    const runs = [run({ agents: [agent("a", 3, "claude-code"), agent("b", 2)] })];
    expect(goesOnIn([next, other, old], runs, old)).toBe(next);
    expect(goesOnIn([next, other, old], runs, other)).toBe(other);
  });

  it("is known by the first instruction of its Run, work in the folder by its own events", () => {
    const calls = [app("codex/b", 2), app("codex/a", 1), call("codex/x")];
    const events = [
      made(1, "prompt", min(0), { call: "codex/x", prompt: null }),
      made(2, "prompt", min(1), { call: "codex/a", prompt: null }),
      made(3, "message", min(2), { call: "codex/b", prompt: 2 }),
    ];
    expect(beganWith(events, calls, calls[0]!)).toBe(2);
    expect(beganWith(events, calls, calls[2]!)).toBeNull();
    expect(beganWith([], calls, calls[0]!)).toBeNull();
  });
});

describe("what the work changed", () => {
  const steps = new Set(["a"]);
  const edit = (id: number, at: number, step: string | null) =>
    made(id, "edit", at, { files: ["x.ts"], ok: true, step, until: at + 1 });

  it("stands in the changes of today", () => {
    const events = [edit(1, min(1), "a"), made(2, "read", min(2))];
    expect(changeOf({ run: null, events }, steps, min(0))).toBe("step:a");
    expect(changeOf({ run: null, events }, steps, min(3))).toBeNull();
    expect(changeOf({ run: null, events: [made(2, "read", min(2))] }, steps, min(0))).toBeNull();
  });

  it("is the result of its Run once that is applied", () => {
    const applied = { files: ["x.ts"], at: min(5), change: "c", episode: 1 };
    expect(changeOf({ run: run(), events: [] }, steps, min(0))).toBeNull();
    expect(changeOf({ run: run({ applied }), events: [] }, steps, min(0))).toBe("run:r");
    expect(changeOf({ run: run({ applied }), events: [] }, steps, min(9))).toBeNull();
  });

  it("is read in its copy, the file that was changed last", () => {
    const place = (id: string, at: number | null) => ({
      ...{ id, edits: at === null ? [] : [{ at }] },
    });
    const files = [
      { path: "one", places: [place("r/a", 1), place("r/b", 9)] },
      { path: "two", places: [place("r/a", 3)] },
      { path: "three", places: [place("", 20)] },
    ] as unknown as FileChange[];
    expect(fileOf(files, "r/a")).toBe("two");
    expect(fileOf(files, "r/b")).toBe("one");
    expect(fileOf(files, "r/c")).toBeNull();
    // Nobody recorded an edit of it: a command wrote it.
    const unsaid = [{ path: "one", places: [place("r/a", null)] }] as unknown as FileChange[];
    expect(fileOf(unsaid, "r/a")).toBe("one");
  });

  it("waits to be applied in the request of its own Run", () => {
    const applies = (id: string, of: string) =>
      request(id, {
        ...{ kind: "apply", detail: { kind: "apply", run: of } as AppRequest["detail"] },
      });
    const open = [request("q"), applies("x", "other"), applies("y", "r")];
    expect(resultOf(open, "r")?.id).toBe("y");
    expect(resultOf(open, null)).toBeUndefined();
  });
});
