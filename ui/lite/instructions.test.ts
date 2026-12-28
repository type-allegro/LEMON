// The way so far of a conversation without a plan (docs/desktop.md 8.7).
import { describe, expect, it } from "vitest";
import type { AppEvent, AppRequest, Call } from "../../shared/app.ts";
import { call, request } from "../state/testing.ts";
import { instructions, mainCall } from "./instructions.ts";

const cut = (id: number, of: string): AppEvent => ({ ...prompt(id, of), stopped: 1 });
const prompt = (id: number, of: string | null, at = id): AppEvent => ({
  ...{ id, at, until: null, call: of, subagent: null, kind: "prompt", ok: null },
  actor: { kind: "person" } as unknown as AppEvent["actor"],
  text: { code: "x", args: {}, text: `Do ${id}` },
  ...{ files: [], lines: null, tests: null, created: [], deleted: [], step: null, prompt: null },
});
const looks = (...args: Parameters<typeof instructions>) =>
  instructions(...args).map(({ id, state }) => `${id} ${state}`);

describe("the instructions", () => {
  const prompts = [prompt(1, "codex/a"), prompt(2, "codex/b"), prompt(3, "codex/a")];

  it("are done but for the last one of a conversation that works", () => {
    const calls = [call("codex/a"), call("codex/b", { state: "idle" })];
    expect(looks(prompts, calls, [])).toEqual(["1 done", "2 done", "3 doing"]);
    const both = [call("codex/a"), call("codex/b")];
    expect(looks(prompts, both, [])).toEqual(["1 done", "2 doing", "3 doing"]);
  });

  it("wait while their conversation waits, since it asked", () => {
    const calls = [call("codex/a", { state: "waiting" })];
    const asked = request("r", { call: "codex/a", at: 77 });
    const [, , last] = instructions(prompts, calls, [asked]);
    expect([last?.state, last?.since, last?.asked]).toEqual(["waiting", 77, asked]);
    expect(looks(prompts, calls, []).at(-1)).toBe("3 waiting");
  });

  it("are all done when the conversation has ended or left the list", () => {
    const ended = [call("codex/a", { state: "ended" })];
    const old = request("r", { call: "codex/a" });
    expect(looks(prompts, ended, [old])).toEqual(["1 done", "2 done", "3 done"]);
    expect(looks([prompt(4, null)], [], [])).toEqual(["4 done"]);
  });

  it("are not done when the agent did not finish them", () => {
    const of = (...args: Parameters<typeof instructions>) =>
      instructions(...args).map(({ id, state, stopped }) => [id, state, stopped]);
    const calls = [call("codex/a", { state: "idle" })];
    const asked = [cut(1, "codex/a"), prompt(2, "codex/a"), cut(3, "codex/a")];
    expect(of(asked, calls, [])).toEqual([
      ["1", "doing", true],
      ["2", "done", false],
      ["3", "doing", true],
    ]);
    // Its agent goes on with it, or left the list.
    expect(of([cut(3, "codex/a")], [call("codex/a")], [])).toEqual([["3", "doing", false]]);
    expect(of([cut(3, "codex/a")], [], [])).toEqual([["3", "doing", true]]);
    const bare = { ...cut(4, "codex/a"), text: { code: "event.called", args: {}, text: "x" } };
    expect(of([bare], calls, [])).toEqual([]);
  });

  it("go on after a message that did not arrive, at which nobody works", () => {
    const lost = { ...cut(3, "codex/a"), calls: [] };
    const of = (state: "working" | "idle") =>
      instructions([prompt(1, "codex/a"), lost], [call("codex/a", { state })], []).map((one) => [
        ...[one.id, one.state, one.stopped],
      ]);
    expect(of("working")).toEqual([
      ["1", "doing", false],
      ["3", "doing", true],
    ]);
    expect(of("idle")).toEqual([
      ["1", "done", false],
      ["3", "doing", true],
    ]);
  });

  it("go on in a copy while any of its agents works at them, whoever got them", () => {
    const [a, b, again] = ["claude-code/a", "codex/b", "claude-code/c"];
    type Of = Parameters<typeof call>[1];
    const at = (id: string, state: "working" | "waiting" | "idle" | "ended", more: Of = {}) =>
      call(id, { state, run: "r", ...more });
    const first = (calls: string[], more: Partial<AppEvent> = {}): AppEvent => ({
      ...{ ...prompt(1, a), prompt: 1, calls, whole: null },
      ...more,
    });
    const later = (calls: string[], more: Partial<AppEvent> = {}): AppEvent => ({
      ...{ ...prompt(5, calls[0]!), prompt: 1, calls },
      ...more,
    });
    const of = (...args: Parameters<typeof instructions>) =>
      instructions(...args).map((one) => [one.id, one.state, one.stopped, one.owners.join(" ")]);

    // One agent is ready, and the other one works or asks.
    const [ready, works] = [at(a, "idle"), at(b, "working")];
    expect(of([first([a, b])], [ready, works], [])).toEqual([["1", "doing", false, b]]);
    const asks = [request("r2", { call: b, at: 8 }), request("r3", { call: a, at: 9 })];
    const [asked] = instructions([first([a, b])], [at(a, "waiting"), at(b, "waiting")], asks);
    expect([asked!.state, asked!.asked?.id, asked!.since]).toEqual(["waiting", "r2", 8]);
    expect(of([first([a, b])], [ready, at(b, "idle")], [])).toEqual([
      ["1", "done", false, `${a} ${b}`],
    ]);

    // Another conversation goes on where the first one failed.
    const tried = [at(a, "ended"), at(again, "working")];
    expect(of([first([a, again])], tried, [])).toEqual([["1", "doing", false, again]]);
    // Nobody does yet.
    expect(of([first([a], { stopped: 3, whole: 3 })], [at(a, "ended")], [])).toEqual([
      ["1", "doing", true, a],
    ]);

    // A message is for the agent it was written to. What came before it stays as it was.
    const both = [first([a, b]), later([b])];
    expect(of(both, [ready, works], [])).toEqual([
      ["1", "done", false, `${a} ${b}`],
      ["5", "doing", false, b],
    ]);
    expect(of(both, [at(a, "working"), works], [])).toEqual([
      ["1", "doing", false, a],
      ["5", "doing", false, b],
    ]);
    const cutFirst = [first([a], { stopped: 3 }), later([a])];
    expect(of(cutFirst, [at(a, "working")], [])).toEqual([
      ["1", "doing", true, a],
      ["5", "doing", false, a],
    ]);

    // All events of a copy name its first instruction.
    const deed = (id: number, kind: AppEvent["kind"], by: string): AppEvent => ({
      ...{ ...prompt(id, by), kind, prompt: 1 },
    });
    const did = [deed(2, "edit", b), deed(3, "read", a), deed(4, "check", b)];
    const does = (...args: Parameters<typeof instructions>) =>
      instructions(...args).map((one) => one.does);
    expect(does([first([a, b])], [ready, works], [], did)).toEqual(["check"]);
    expect(does(both, [ready, works], [], did)).toEqual([null, null]);
    expect(does(both, [ready, works], [], [...did, deed(6, "run", b)])).toEqual([null, "run"]);
  });

  describe("of work in a copy", () => {
    const [a, b, again] = ["claude-code/a", "codex/b", "claude-code/c"];
    const at = (id: string, state: Call["state"], run = "r") => call(id, { state, run });
    const asks = (detail: AppRequest["detail"]) =>
      request("asks", { kind: detail.kind as "apply" | "conflict", via: "run", at: 9, detail });
    const result = asks({
      ...{ kind: "apply", run: "r", files: [], checks: null },
      ...{ changed: false, shared: null, blocked: null },
    });
    const versions = asks({ kind: "conflict", run: "r", path: "x", sides: [], checks: null });
    const first = (calls: string[]): AppEvent => ({ ...prompt(1, a), prompt: 1, calls });
    const later = (calls: string[], more: Partial<AppEvent> = {}): AppEvent => ({
      ...{ ...prompt(5, calls[0]!), prompt: 1, calls },
      ...more,
    });
    const of = (...args: Parameters<typeof instructions>) =>
      instructions(...args).map((one) => [
        ...[one.id, one.stopped ? "stopped" : one.state, one.asked?.id, one.owners.join(" ")],
      ]);

    it("wait for the person's word on its result, since it was asked for", () => {
      const checked: AppEvent = { ...prompt(4, a), kind: "check", prompt: 1 };
      const [one] = instructions([first([a])], [at(a, "waiting")], [result], [checked]);
      expect([one!.state, one!.asked, one!.since]).toEqual(["waiting", result, 9]);

      // The work of several agents belongs to no one of them, so their conversations are idle.
      const [ready, too] = [at(a, "idle"), at(b, "idle")];
      for (const asked of [result, versions])
        expect(of([first([a, b])], [ready, too], [asked])).toEqual([
          ["1", "waiting", "asks", `${a} ${b}`],
        ]);
      // It has what came of the last message as well. What came before that one is done.
      expect(of([first([a, b]), later([b])], [ready, too], [result])).toEqual([
        ["1", "done", undefined, `${a} ${b}`],
        ["5", "waiting", "asks", b],
      ]);
      // One attempt failed, and the other one has ended since.
      const over = [at(a, "ended"), at(again, "ended")];
      expect(of([first([a, again])], over, [result])).toEqual([
        ["1", "waiting", "asks", `${a} ${again}`],
      ]);
      // That of another copy is another work.
      expect(of([first([a])], [at(a, "idle", "s")], [result])).toEqual([
        ["1", "done", undefined, a],
      ]);
    });

    it("have nothing of a message that the agent has not begun with in the result", () => {
      const doubt = later([a], { unsure: "start", stopped: 7 });
      expect(of([first([a]), doubt], [at(a, "waiting")], [result])).toEqual([
        ["1", "waiting", "asks", a],
        ["5", "stopped", undefined, a],
      ]);
      // One that may have reached it in its turn is where the agent is.
      const into = later([a], { unsure: "turn" });
      expect(of([first([a]), into], [at(a, "waiting")], [result])).toEqual([
        ["1", "done", undefined, a],
        ["5", "waiting", "asks", a],
      ]);
    });
  });

  it("stay as they are while Codex works on without its answer", () => {
    const asked = request("r", { call: "codex/a", kind: "question", goesOn: true });
    expect(looks(prompts, [call("codex/a")], [asked])).toEqual(["1 done", "2 done", "3 doing"]);
  });

  it("say what the agent did last for the one that goes on", () => {
    const calls = [call("codex/a"), call("codex/b")];
    const deed = (id: number, of: string, kind: AppEvent["kind"], under: number): AppEvent => ({
      ...prompt(id, of),
      ...{ kind, prompt: under },
    });
    const asked = [prompt(2, "codex/b"), prompt(3, "codex/a")].map((one) => ({
      ...one,
      prompt: one.id,
    }));
    const deeds = [
      ...[deed(4, "codex/a", "read", 3), deed(5, "codex/b", "check", 2)],
      ...[deed(6, "codex/a", "edit", 3), deed(7, "codex/b", "run", 1)],
    ];
    const does = (...args: Parameters<typeof instructions>) =>
      instructions(...args).map((one) => one.does);
    // What came for an earlier instruction says nothing about this one.
    expect(does(asked, calls, [], deeds)).toEqual(["check", "edit"]);
    expect(does(asked, calls, [])).toEqual([null, null]);
    expect(does(asked, [call("codex/a", { state: "idle" })], [], deeds)).toEqual([null, null]);
  });

  it("leave out a call without a task when the agent is through with it", () => {
    const bare = { ...prompt(4, "codex/a"), text: { code: "event.called", args: {}, text: "x" } };
    const both = [prompt(1, "codex/a"), bare];
    expect(looks(both, [call("codex/a")], [])).toEqual(["1 done", "4 doing"]);
    expect(looks(both, [call("codex/a", { state: "idle" })], [])).toEqual(["1 done"]);
  });

  it("say nothing about how far they are", () => {
    expect(instructions(prompts, [call("codex/a")], []).every((one) => one.share === null)).toBe(
      true,
    );
  });
});

describe("the conversation the map is about", () => {
  it("is the last one called that has not ended", () => {
    const old = call("codex/a", { called: 1 });
    const later = call("codex/b", { called: 2 });
    const gone = call("codex/c", { called: 3, state: "ended" });
    expect(mainCall([old, gone, later])).toBe(later);
    expect(mainCall([gone])).toBe(gone);
    expect(mainCall([])).toBeNull();
  });
});
