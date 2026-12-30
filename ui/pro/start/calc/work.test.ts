import { describe, expect, it } from "vitest";
import type { AppEvent, AppRequest, Call, CallId } from "../../../../shared/app.ts";
import type { CodeRun, CodeRunAgent } from "../../../../shared/coderun.ts";
import type { Tool } from "../../../../shared/journal.ts";
import { build, trackOf } from "../../timeline/calc/index.ts";
import {
  made,
  madeCall,
  madePlan,
  madeStep,
  MINUTE,
  NOON,
} from "../../timeline/calc/madeEvents.ts";
import { request } from "../../../state/testing.ts";
import {
  appliedIn,
  changesAt,
  eventsOf,
  failureOf,
  firstOf,
  isInWork,
  lastOf,
  newestOf,
  partFor,
  partsOf,
  recordedAs,
  restAt,
  restOf,
  runOf,
  saidIn,
  stateOf,
  waitsFor,
  waitsIn,
  WHOLE,
  withFile,
} from "./work.ts";

const at = (minutes: number) => NOON + minutes * MINUTE;
const coded = (text: string) => ({ code: "made", args: {}, text });

const agent = (letter: string, more: Partial<CodeRunAgent> = {}): CodeRunAgent => ({
  ...{ id: letter, letter, tool: "codex", model: null, extra: null, worktree: "/w", branch: "b" },
  ...{ state: "running", attempt: 1, attempts: 3, session: 1 },
  ...{ result: null, verify: null, failure: null },
  ...more,
});
const run = (more: Partial<CodeRun> = {}): CodeRun => ({
  ...{ id: "r", number: 1, workspace: "p", title: "", task: "" },
  base: { head: "", commit: "", dirty: false, digest: "", branch: "main" },
  ...{ agents: [agent("a")], verify: null, state: "running", stage: "work", block: null },
  ...{ hold: false, interrupted: false, verification: null, disposition: null, applied: null },
  merge: {
    ...{ state: "pending", commit: null, files: 0, merged: [], error: null, changes: [] },
    conflicts: [],
  },
  ...{ successor: null, notice: null, confirmedAt: null, stale: false, stalePaths: [] },
  ...{ createdAt: 0, updatedAt: 0, seq: 1, lastEvent: 1 },
  ...more,
});

describe("how work in a copy stands", () => {
  const state = (more: Partial<CodeRun>, asked = false, letter = "a") =>
    stateOf({ run: run(more), letter, call: null, asked });

  it("follows the Run", () => {
    expect(state({})).toBe("running");
    expect(state({ state: "verified" })).toBe("ready");
    expect(state({ state: "applying" })).toBe("applying");
    expect(state({ state: "approved" })).toBe("applied");
    expect(state({ state: "rejected" })).toBe("discarded");
    expect(state({ state: "cancelling" })).toBe("stopping");
    expect(state({ state: "cancelled" })).toBe("stopped");
    expect(state({ state: "superseded" })).toBe("checking");
    expect(state({ state: "paused", hold: true })).toBe("paused");
  });

  it("is checked again while a newer Run has its result and no agent works in it", () => {
    const again = (more: Partial<CodeRun>) =>
      stateOf({ run: run(more), letter: "a", call: null, asked: false, isPast: true });
    for (const state of ["preparing", "merging", "verifying"])
      expect(again({ state })).toBe("checking");
    expect(again({ state: "verified" })).toBe("ready");
    expect(again({ state: "blocked", block: "verifyFailed" })).toBe("failed");
  });

  it("stands in the last Run that was made of its result", () => {
    const line = [
      run({ id: "c" }),
      run({ id: "a", state: "superseded", successor: "b" }),
      run({ id: "b", state: "superseded", successor: "c" }),
    ];
    expect(newestOf(line, "a")?.id).toBe("c");
    expect(newestOf(line, "c")?.id).toBe("c");
    expect(newestOf(line.slice(1), "a")?.id).toBe("b");
    expect(newestOf(line, "x")).toBe(null);
    expect(newestOf([run({ id: "a", successor: "a" })], "a")?.id).toBe("a");
  });

  it("waits while a request is open or the versions do not fit", () => {
    expect(state({}, true)).toBe("waiting");
    expect(state({ state: "blocked", block: "mergeConflict" })).toBe("waiting");
  });

  it("is interrupted before anything else that is not over", () => {
    expect(state({ interrupted: true }, true)).toBe("interrupted");
    expect(state({ interrupted: true, state: "cancelled" })).toBe("stopped");
  });

  it("failed when its agent gave up, also while the other one works", () => {
    const agents = [agent("a", { state: "failed" }), agent("b")];
    expect(state({ agents })).toBe("failed");
    expect(state({ agents }, false, "b")).toBe("running");
    expect(state({ agents: [agent("a", { state: "lost" })] })).toBe("failed");
  });

  it("failed when the merged result does not pass", () => {
    expect(state({ state: "blocked", block: "verifyFailed" })).toBe("failed");
  });
});

describe("the request the work waits for", () => {
  const own = { call: "codex/a" } as const;
  const conflict = request("conflict", {
    via: "run",
    detail: { kind: "conflict", run: "r", path: "a.ts", sides: [] },
  } as never);
  const waits = (...open: AppRequest[]) => waitsFor(open, "codex/a", "r")?.id;

  it("is that of its agent, else of its Run", () => {
    const other = request("other", { call: "codex/b" });
    expect(waits(other, conflict, request("own", own))).toBe("own");
    expect(waits(other, conflict)).toBe("conflict");
    expect(waits(other)).toBe(undefined);
  });

  it("is none the agent goes on without", () => {
    const aside = request("aside", { ...own, goesOn: true });
    expect(waits(aside)).toBe(undefined);
    expect(waits(aside, conflict)).toBe("conflict");
    expect(waits(aside, request("own", own))).toBe("own");
  });
});

describe("the request a Run waits for", () => {
  const calls = [
    madeCall("codex/a", { origin: "app", run: "r" }),
    madeCall("codex/b", { origin: "app", run: "r" }),
    madeCall("codex/c", { origin: "app", run: "other" }),
  ];
  const conflict = request("conflict", {
    via: "run",
    detail: { kind: "conflict", run: "r", path: "a.ts", sides: [] },
  } as never);
  const waits = (...open: AppRequest[]) => waitsIn(open, calls, "r")?.id;

  it("is that of any of its agents, else of its result", () => {
    const other = request("other", { call: "codex/c" });
    const own = request("own", { call: "codex/b" });
    expect(waits(other, conflict, own)).toBe("own");
    expect(waits(other, conflict)).toBe("conflict");
    expect(waits(other)).toBe(undefined);
  });

  it("is none its agent goes on without", () => {
    const aside = request("aside", { call: "codex/a", goesOn: true });
    expect(waits(aside)).toBe(undefined);
    expect(waits(aside, request("own", { call: "codex/b" }))).toBe("own");
  });
});

describe("how work in the folder stands", () => {
  const state = (more: Parameters<typeof madeCall>[1], asked = false) =>
    stateOf({ run: null, letter: null, call: madeCall("codex/a", more), asked });

  it("follows its conversation", () => {
    expect(state({ state: "working" })).toBe("running");
    expect(state({ state: "waiting" })).toBe("waiting");
    expect(state({ state: "working" }, true)).toBe("waiting");
    expect(state({ state: "idle" })).toBe("done");
    // What was finished stays so when its conversation has ended since.
    expect(state(CLOSED)).toBe("done");
    expect(state(GONE)).toBe("done");
  });

  const CLOSED = { state: "ended", ended: { at: 1, how: "closed" } } as const;
  const GONE = { state: "ended", ended: { at: 1, how: "gone" } } as const;
  const after = (last: Partial<typeof WHOLE>, more: Partial<Call>) =>
    stateOf({
      ...{ run: null, letter: null, asked: false, last: { ...WHOLE, ...last } },
      call: madeCall("codex/a", more),
    });

  it("has stopped when the agent did not finish the last instruction", () => {
    const states = [{ state: "idle" }, { state: "working" }, CLOSED, GONE] as const;
    const said = states.map((more) => after({ isCut: true }, more));
    expect(said).toEqual(["stopped", "running", "stopped", "stopped"]);
    // It was finished, and the program failed with the next message, which did not arrive.
    expect(after({ error: coded("Codex exited with code 3.") }, GONE)).toBe("stopped");
  });

  it("was interrupted only in an instruction, and by LEMON or the computer", () => {
    const interrupted = { isCut: true, isInterrupted: true };
    expect(after(interrupted, GONE)).toBe("interrupted");
    expect(after({ isInterrupted: true }, GONE)).toBe("done");
    // The person opened it again.
    expect(after(interrupted, { state: "working" })).toBe("running");
  });

  it("says what cut it", () => {
    const own = { call: "codex/a", actor: "codex" } as const;
    const asks = (id: number, stopped?: number) =>
      made(id, "prompt", at(id), { ...own, prompt: null, ...(stopped && { stopped }) });
    const error = { code: "event.session.failed", args: { reason: "limit" }, text: "limit" };
    const fails = (id: number, prompt = 1) =>
      made(id, "session", at(id), { ...own, prompt, text: error });
    const other = made(9, "prompt", at(9), { prompt: null, call: "codex/b", stopped: at(9) });
    const of = (...events: AppEvent[]) => lastOf([...events, other], "codex/a");
    const cut = { ...WHOLE, isCut: true };
    expect(of(asks(1))).toEqual(WHOLE);
    expect(of(asks(1, at(2)))).toEqual(cut);
    expect(of(asks(1, at(2)), fails(2))).toEqual({ ...cut, error });
    // The error of an earlier instruction is not told of the last one.
    expect(of(asks(1, at(2)), fails(2), asks(3))).toEqual(WHOLE);
    expect(of(asks(1, at(2)), fails(2), asks(3, at(4)))).toEqual(cut);
    // A message that did not arrive began nothing: the work stands as before it.
    const lost = made(3, "prompt", at(3), { ...own, calls: [], stopped: at(3) });
    expect(of(asks(1), lost)).toEqual(WHOLE);
    expect(of(asks(1, at(4)), lost, fails(4))).toEqual({ ...cut, error });
    // Neither has one whose turn is not confirmed.
    const doubt = made(3, "prompt", at(3), { ...own, unsure: "start", stopped: at(3) });
    expect(of(asks(1), doubt)).toEqual(WHOLE);
    expect(of(asks(1, at(2)), doubt)).toEqual({ ...cut, error: null });
    // One that was written into a turn is told how that one ended, also where it is not confirmed.
    const { stopped, ...into } = { ...doubt, unsure: "turn" as const };
    expect(of(asks(1), into)).toEqual(WHOLE);
    expect(of(asks(1), { ...into, stopped: at(4) }, fails(4, 3))).toEqual({ ...cut, error });
    expect(of()).toEqual(WHOLE);
  });

  it("does not name an error that the agent went on after by itself", () => {
    const own = { call: "codex/a", actor: "codex", prompt: 1 } as const;
    const asks = (stopped?: number) =>
      made(1, "prompt", at(1), { ...own, prompt: null, ...(stopped && { stopped }) });
    const says = (id: number, code: string) =>
      made(id, "session", at(id), {
        ...own,
        ok: false,
        text: { code, args: {}, text: String(id) },
      });
    const [first, second] = [says(2, "event.session.failed"), says(4, "event.session.failed")];
    const speaks = made(3, "message", at(3), own);
    const of = (...events: AppEvent[]) => lastOf(events, "codex/a").error?.text ?? null;
    expect(of(asks(at(2)), first)).toBe("2");
    // The person stopped it then, another error ended it, or its program ended in it, also before it
    // had said or done anything more.
    for (const since of [[speaks], []]) {
      expect(of(asks(at(4)), first, ...since)).toBe(null);
      expect(of(asks(at(4)), first, ...since, second)).toBe("4");
      expect(of(asks(at(4)), first, ...since, says(4, "session.error.exited"))).toBe("4");
    }
    // It finished its work, and its program ended with the next message.
    const lost = made(4, "prompt", at(4), { ...own, prompt: 4, calls: [], stopped: at(4) });
    expect(of(asks(), first, speaks, lost, says(5, "session.error.exited"))).toBe("5");
    expect(of(asks(), first, speaks, lost)).toBe(null);
    // What is told later than the error that ended it does not hide that error: a sub-agent works on,
    // and the person takes an edit back.
    const later = made(3, "undo", at(3), own);
    expect(of(asks(at(2)), first, { ...speaks, subagent: "look" }, later)).toBe("2");
  });

  it("does not say of a turn how the one before it ended", () => {
    // The message was sent into a turn that was over a moment later, and began the next one.
    const own = { call: "codex/a", actor: "codex" } as const;
    const asks = (id: number, stopped: number) =>
      made(id, "prompt", at(id), { ...own, prompt: id, stopped });
    const told = (id: number, code: string, prompt: number) =>
      made(id, "session", at(id), {
        ...{ ...own, ok: false, prompt },
        text: { code, args: {}, text: code },
      });
    const both = [asks(1, at(3)), asks(2, at(5)), told(3, "event.session.failed", 1)];
    const of = (...events: AppEvent[]) => lastOf([...both, ...events], "codex/a").error?.code;
    // The person stopped it, or its program ended in it.
    expect(of()).toBeUndefined();
    expect(of(told(5, "session.error.exited", 2))).toBe("session.error.exited");
    expect(of(told(5, "event.session.failed", 2))).toBe("event.session.failed");
  });

  it("says how its program ended only when that ended an instruction or lost a message", () => {
    const own = { call: "codex/a", actor: "codex" } as const;
    const exited = coded("Codex exited with code 3.");
    const asks = (stopped?: number) =>
      made(1, "prompt", at(1), { ...own, prompt: null, ...(stopped && { stopped }) });
    const lost = made(2, "prompt", at(2), { ...own, calls: [], stopped: at(2) });
    const ends = made(4, "session", at(4), { ...own, text: exited, ok: false });
    const of = (...events: AppEvent[]) => after(lastOf(events, "codex/a"), GONE);
    // It had finished and was waiting for the next message.
    expect(lastOf([asks(), ends], "codex/a")).toEqual(WHOLE);
    expect(of(asks(), ends)).toBe("done");
    expect(lastOf([asks(at(4)), ends], "codex/a")).toEqual({
      ...{ isCut: true, isInterrupted: false, error: exited },
    });
    expect(of(asks(at(4)), ends)).toBe("stopped");
    // It ended with the next message, which it had not read.
    expect(lastOf([asks(), lost, ends], "codex/a").error).toEqual(exited);
    expect(of(asks(), lost, ends)).toBe("stopped");
  });

  it("says how its program ended, where the agent itself said nothing", () => {
    const own = { call: "codex/a", actor: "codex" } as const;
    const asks = (stopped?: number) =>
      made(1, "prompt", at(1), { ...own, prompt: null, ...(stopped && { stopped }) });
    const told = (id: number, code: string, ok?: boolean) =>
      made(id, "session", at(id), {
        ...{ ...own, ...(ok === undefined ? {} : { ok }) },
        text: { code, args: {}, text: code },
      });
    const of = (...events: AppEvent[]) => {
      const { isCut, isInterrupted, error } = lastOf(events, "codex/a");
      return [isCut, isInterrupted, error?.code ?? null];
    };
    const exits = (id: number) => told(id, "session.error.exited", false);
    const fails = told(2, "event.session.failed", false);
    expect(of(asks(at(2)), exits(2))).toEqual([true, false, "session.error.exited"]);
    expect(of(asks(at(2)), fails, exits(3))).toEqual([true, false, "event.session.failed"]);
    // It ended with a message that did not arrive, after work that was finished.
    const lost = made(3, "prompt", at(3), { ...own, calls: [], stopped: at(3) });
    expect(of(asks(), lost, exits(4))).toEqual([false, false, "session.error.exited"]);
    const interrupted = told(4, "event.session.interrupted");
    expect(of(asks(at(4)), interrupted)).toEqual([true, true, null]);
    // An error had ended its turn before the computer was shut down.
    expect(of(asks(at(2)), fails, interrupted)).toEqual([true, false, "event.session.failed"]);
    // What came after it says how it stands now.
    expect(of(asks(at(4)), interrupted, told(5, "event.session.resumed"))).toEqual([
      true,
      false,
      null,
    ]);
    expect(of(asks(at(4)), interrupted, told(5, "event.session.end"))).toEqual([true, false, null]);
  });
});

describe("work whose result was applied in part", () => {
  const taken = (at: number, ...files: string[]) => ({ files, at, change: "c", episode: 1 });
  const first = run({
    ...{ id: "a", state: "approved", successor: "b" },
    applied: { ...taken(at(1), "one.ts"), rest: ["two.ts", "three.ts"] },
  });
  const rest = (more: Partial<CodeRun> = {}) =>
    run({
      ...{ id: "b", state: "verified", updatedAt: at(9) },
      rest: { of: "a", applied: ["one.ts"], files: ["two.ts", "three.ts"] },
      ...more,
    });
  const after = (...runs: CodeRun[]) => {
    const found = restOf([...runs, first], "a");
    return found && [found.run.id, found.state, found.count, found.at];
  };

  it("stays in the Run whose result was applied", () => {
    expect(newestOf([rest(), first], "a")?.id).toBe("a");
    expect(newestOf([rest(), first], "b")?.id).toBe("b");
    // One that was checked again before it was applied is found from the first of its Runs.
    const older = run({ id: "z", state: "superseded", successor: "a" });
    expect(newestOf([rest(), first, older], "z")?.id).toBe("a");
  });

  it("has a rest that waits, whatever the host still does with it", () => {
    expect(after(rest())).toEqual(["b", "waits", 2, null]);
    for (const state of ["preparing", "verifying", "blocked", "interrupted"])
      expect(after(rest({ state }))).toEqual(["b", "waits", 2, null]);
    // It is checked again, and the host has not told of the newer Run yet.
    const gone = rest({ state: "superseded", successor: "c" });
    expect(after(gone)).toEqual(["b", "waits", 2, null]);
    expect(after(gone, rest({ id: "c", state: "verifying" }))).toEqual(["c", "waits", 2, null]);
  });

  it("says when its rest was applied or discarded", () => {
    const applied = taken(at(5), "two.ts", "three.ts");
    expect(after(rest({ state: "approved", applied }))).toEqual(["b", "applied", 2, at(5)]);
    for (const state of ["rejected", "cancelled"])
      expect(after(rest({ state }))).toEqual(["b", "discarded", 2, at(9)]);
  });

  it("has the rest of a rest that was applied in part", () => {
    const part = rest({
      ...{ state: "approved", successor: "c" },
      applied: { ...taken(at(5), "two.ts"), rest: ["three.ts"] },
    });
    const files = { of: "b", applied: ["one.ts", "two.ts"], files: ["three.ts"] };
    const last = rest({ id: "c", rest: files });
    expect(after(part, last)).toEqual(["c", "waits", 1, null]);
    expect(restOf([part, last], "b")?.run.id).toBe("c");
    expect(after(part, { ...last, state: "rejected" })).toEqual(["c", "discarded", 1, at(9)]);
  });

  it("has none when all was applied, and none that the host does not tell of", () => {
    expect(restOf([run({ id: "a", state: "approved", applied: taken(1, "one.ts") })], "a")).toBe(
      null,
    );
    expect(after()).toBe(null);
    // Nothing is left of a rest that was applied whole.
    const done = rest({ state: "approved", applied: taken(at(5), "two.ts", "three.ts") });
    expect(restOf([done, first], "b")).toBe(null);
    expect(restAt(done)?.state).toBe("applied");
    expect(restAt(first)).toBe(null);
    expect(restOf([], "a")).toBe(null);
  });

  it("reads as applied, whatever becomes of its rest", () => {
    // The host names the Run of the rest with the conversation.
    const call = madeCall("codex/a", { origin: "app", run: "b" });
    const of = (more: Partial<CodeRun>, asked = false) =>
      stateOf({ run: rest(more), letter: "a", call, asked });
    for (const state of ["preparing", "verifying", "verified", "interrupted", "applying"])
      expect(of({ state })).toBe("applied");
    expect(of({ state: "approved", applied: taken(1, "two.ts") })).toBe("applied");
    expect(of({ state: "rejected" })).toBe("applied");
    expect(of({ state: "cancelled" })).toBe("applied");
    const agents = [agent("a", { state: "failed" })];
    expect(of({ state: "blocked", block: "verifyFailed", agents })).toBe("applied");
    expect(of({ state: "blocked", block: "mergeConflict" }, true)).toBe("applied");
  });

  it("tells how the rest itself stands where no conversation is asked about", () => {
    const of = (more: Partial<CodeRun>) =>
      stateOf({ run: rest(more), letter: null, call: null, asked: false, isPast: true });
    expect(of({ state: "verifying" })).toBe("checking");
    expect(of({ state: "verified" })).toBe("ready");
    expect(of({ state: "blocked", block: "verifyFailed" })).toBe("failed");
    expect(of({ state: "rejected" })).toBe("discarded");
  });

  it("was applied in the Run before that of the rest", () => {
    expect(appliedIn([rest(), first], rest()).id).toBe("a");
    expect(appliedIn([first], first).id).toBe("a");
    const done = rest({ state: "approved", applied: taken(at(5), "two.ts", "three.ts") });
    expect(appliedIn([done, first], done).id).toBe("b");
    // The host did not tell of the older one.
    expect(appliedIn([rest()], rest()).id).toBe("b");
  });
});

describe("who works on it", () => {
  const events = [
    made(1, "prompt", at(0), { prompt: null, call: "codex/x", actor: "codex" }),
    made(2, "edit", at(1), { call: "codex/x", actor: "codex", files: ["a.ts"] }),
    made(3, "read", at(1), { call: "cursor/z", actor: "cursor" }),
  ];
  const track = trackOf(build(events, null, []), "prompt:1")!;
  const calls = [
    madeCall("claude-code/y", { origin: "app", run: "r", session: 8 }),
    madeCall("codex/x", { origin: "app", run: "r", session: 7 }),
    madeCall("cursor/z"),
    madeCall("codex/w", { origin: "app", run: "other", session: 9 }),
  ];
  const agents = [
    agent("a", { session: 7, branch: "lemonade/sum-codex" }),
    agent("b", { session: 8, tool: "claude-code", branch: "lemonade/sum-claude" }),
  ];

  it("work for one Run, or in the folder", () => {
    expect(runOf(track, calls)).toBe("r");
    expect(runOf(track, [madeCall("codex/x", { origin: "app" })])).toBe(null);
    expect(runOf(track, [madeCall("codex/x", { origin: "hook", run: "r" } as never)])).toBe(null);
  });

  it("are the agents of the Run in its order, also one nothing is recorded of yet", () => {
    expect(partsOf(track, calls, [run({ agents })])).toEqual([
      { call: "codex/x", tool: "codex", letter: "a", copy: "sum-codex", isPast: false },
      {
        call: "claude-code/y",
        tool: "claude-code",
        letter: "b",
        copy: "sum-claude",
        isPast: false,
      },
    ]);
  });

  it("are told apart by their sessions when both are the same tool", () => {
    const same = [agent("a", { session: 8 }), agent("b", { session: 7 })];
    const both = [calls[1]!, madeCall("codex/v", { origin: "app", run: "r", session: 8 })];
    const parts = partsOf(track, both, [run({ agents: same })]);
    expect(parts.map(({ call, letter }) => [call, letter])).toEqual([
      ["codex/v", "a"],
      ["codex/x", "b"],
    ]);
  });

  it("keep their letters when the result is checked again, in the newer copies", () => {
    const same = [agent("a", { session: 8 }), agent("b", { session: 7 })];
    const before = run({ id: "r", agents: same, state: "superseded", successor: "s" });
    const copies = { a: "lemonade/sum-codex-a-2", b: "lemonade/sum-codex-b-2" };
    const newer = (session: number | null) =>
      run({
        id: "s",
        agents: [
          agent("a", { session: null, branch: copies.a }),
          agent("b", { session, branch: copies.b }),
        ],
      });
    const of = (id: string, session: number) =>
      madeCall(`codex/${id}`, { origin: "app", run: "s", session });
    const both = [of("x", 7), of("v", 8)];
    const told = (calls: ReturnType<typeof of>[], session: number | null) =>
      partsOf(track, calls, [before, newer(session)]).map(
        ({ call, letter, copy, isPast }) => [call, letter, copy, isPast] as const,
      );
    expect(told(both, null)).toEqual([
      ["codex/v", "a", "sum-codex-a-2", true],
      ["codex/x", "b", "sum-codex-b-2", true],
    ]);
    // The one that puts the versions together works in the newer copy, in a conversation of its own.
    expect(told([of("u", 11), ...both], 11)).toEqual([
      ["codex/v", "a", "sum-codex-a-2", true],
      ["codex/u", "b", "sum-codex-b-2", false],
    ]);
  });

  it("are chosen by a conversation of theirs, also by one that another goes on for", () => {
    const parts = partsOf(track, calls, [run({ agents })]);
    const letterOf = (call: CallId | null, all = parts) => partFor(all, call)?.letter ?? null;
    expect(letterOf("claude-code/y")).toBe("b");
    expect(letterOf("claude-code/earlier")).toBe("b");
    expect(letterOf("cursor/z")).toBe(null);
    expect(letterOf(null)).toBe(null);
    // Nobody knows which of two agents with the same program it was.
    const same = parts.map((part) => ({ ...part, tool: "codex" as const }));
    expect(letterOf("codex/earlier", same)).toBe(null);
    expect(letterOf("codex/x", same)).toBe("a");
  });

  it("are the conversations themselves while the Run is not known", () => {
    expect(partsOf(track, calls, []).map(({ call, letter }) => [call, letter])).toEqual([
      ["claude-code/y", null],
      ["codex/x", null],
    ]);
  });
});

describe("what failed", () => {
  it("is what the chosen agent's last attempt says, and he tries again", () => {
    const agents = [
      agent("a", { state: "failed", failure: coded("A gave up") }),
      agent("b", { state: "failed", failure: coded("B gave up") }),
    ];
    expect(failureOf(run({ agents }), "b")).toMatchObject({
      what: { text: "B gave up" },
      again: "b",
    });
  });

  it("is the check of the merged result, and the agent that began first repairs it", () => {
    const verification = {
      ...{ passed: false, command: "npm test", exitCode: 1, output: "1 failed" },
      ...{ at: 1, testsPassed: 52, testsFailed: 1 },
    };
    const agents = [agent("a", { state: "done" }), agent("b", { state: "done" })];
    const failed = run({ agents, verification, state: "blocked", block: "verifyFailed" });
    expect(failureOf(failed, "b")).toEqual({
      what: null,
      check: { command: "npm test", output: "1 failed" },
      again: "a",
    });
  });

  it("is what the other agent met when the chosen one is done", () => {
    const agents = [
      agent("a", { state: "done" }),
      agent("b", { state: "failed", failure: coded("B gave up") }),
    ];
    const failed = run({ agents, state: "blocked", block: "partialFailure" });
    expect(failureOf(failed, "a")).toMatchObject({ what: { text: "B gave up" }, again: "b" });
  });

  it("is what the Run says when no agent failed", () => {
    const agents = [agent("a", { state: "done" })];
    const failed = run({ agents, state: "blocked", notice: coded("Could not be merged") });
    expect(failureOf(failed, "a")).toEqual({
      ...{ what: coded("Could not be merged"), check: null, again: "a" },
    });
  });
});

describe("work at a step of the plan", () => {
  // An agent of a Run takes up a step, and so does one in the folder at its second message.
  const calls = [
    madeCall("codex/a", { origin: "app", run: "r1", session: 1 }),
    madeCall("claude-code/b", { origin: "app", run: "r1", session: 2 }),
    madeCall("claude-code/c", { origin: "app" }),
  ];
  const by = (call: CallId, more: Partial<AppEvent> = {}) => ({
    ...{ call, actor: call.split("/")[0] as Tool, ...more },
  });
  const events = [
    made(1, "prompt", at(0), by("codex/a", { prompt: 1 })),
    made(2, "message", at(1), by("codex/a", { prompt: 1, step: "read" })),
    made(3, "edit", at(2), by("claude-code/b", { prompt: 1, step: "add", files: ["a.mjs"] })),
    made(4, "prompt", at(3), by("claude-code/c", { prompt: 4 })),
    made(5, "prompt", at(4), by("claude-code/c", { prompt: 5 })),
    made(6, "edit", at(5), by("claude-code/c", { prompt: 5, step: "add", files: ["b.mjs"] })),
    made(7, "message", at(6), by("claude-code/z", { prompt: 7, step: "add" })),
  ];
  const model = build(events, madePlan([madeStep("read"), madeStep("add")]), calls);
  const firstAt = (track: string, call: CallId) => firstOf(trackOf(model, track)!, calls, call);
  const workAt = (track: string, call: CallId) =>
    model.events.filter(isInWork(firstAt(track, call), call));
  const idsOf = (work: readonly AppEvent[]) => work.map(({ id }) => id);

  it("has all that was recorded of it, whichever of its tracks is on screen", () => {
    for (const track of ["prompt:1", "step:read", "step:add"])
      for (const call of ["codex/a", "claude-code/b"] as const)
        expect(idsOf(workAt(track, call))).toEqual([1, 2, 3]);
    for (const track of ["prompt:4", "prompt:5", "step:add"])
      expect(idsOf(workAt(track, "claude-code/c"))).toEqual([4, 5, 6]);
  });

  it("follows one instruction in a copy, and many in the folder", () => {
    for (const track of ["prompt:1", "step:read", "step:add"])
      expect(firstAt(track, "codex/a")).toBe(1);
    // Nothing of the agent was recorded there yet.
    expect(firstOf(trackOf(model, "prompt:4")!, calls, "codex/a")).toBe(null);
    expect(firstAt("prompt:4", "claude-code/c")).toBe(null);
  });

  it("is that of the clip which was chosen, where a step has more than one", () => {
    const track = trackOf(model, "step:add")!;
    const agents = [agent("a", { session: 1 }), agent("b", { session: 2, tool: "claude-code" })];
    const runs = [run({ id: "r1", agents })];
    const partsFor = (meant: CallId | null) =>
      partsOf(track, calls, runs, meant).map(({ call }) => call);
    for (const meant of [null, "codex/a", "claude-code/b", "claude-code/z"] as const) {
      expect(runOf(track, calls, meant)).toBe("r1");
      expect(partsFor(meant)).toEqual(["codex/a", "claude-code/b"]);
    }
    expect(runOf(track, calls, "claude-code/c")).toBe(null);
    expect(partsFor("claude-code/c")).toEqual(["claude-code/c"]);
  });

  it("shows its changes in the folder where they stand", () => {
    const work = workAt("prompt:4", "claude-code/c");
    const steps = new Set(["read", "add"]);
    expect(changesAt("prompt:4", work, steps)).toBe("step:add");
    expect(changesAt("prompt:5", work, steps)).toBe("step:add");
    // The plan has the step no more.
    expect(changesAt("prompt:4", work, new Set())).toBe("prompt:5");
    const own = [
      ...work,
      made(8, "edit", at(7), by("claude-code/c", { prompt: 4, files: ["c.mjs"] })),
    ];
    expect(changesAt("prompt:4", own, steps)).toBe("prompt:4");
    // It changed nothing, for a write that was refused is no change.
    const none = [
      ...work.slice(0, 2),
      made(9, "edit", at(8), by("claude-code/c", { step: "add", ok: false, files: ["a.mjs"] })),
    ];
    expect(changesAt("prompt:4", none, steps)).toBe("prompt:4");
  });
});

describe("the messages", () => {
  const events = [
    made(1, "prompt", at(0), { prompt: null }),
    made(2, "read", at(1)),
    made(3, "message", at(2)),
    made(4, "message", at(3), { call: "codex/b", actor: "codex" }),
    made(5, "prompt", at(4)),
  ];
  const model = build(events, null, []);
  const track = trackOf(model, "prompt:1")!;
  const said = (call: string) => saidIn(eventsOf(track), call).map(({ id }) => id);

  it("are what the person and this agent said, in the order of time", () => {
    expect(said("claude-code/a")).toEqual([1, 3, 5]);
    expect(saidIn(eventsOf(track), "claude-code/a").map(({ who }) => who)).toEqual([
      null,
      "claude-code",
      null,
    ]);
  });

  it("have the answer to a question of the agent as the person's own words", () => {
    const by = { call: "claude-code/a", prompt: 1 } as const;
    const answer = made(6, "message", at(6), {
      ...by,
      actor: "person",
      text: coded("Color? Blue"),
    });
    const own = trackOf(build([...events, answer], null, []), "prompt:1")!;
    const last = saidIn(eventsOf(own), "claude-code/a").at(-1)!;
    expect([last.id, last.who, last.answers]).toEqual([6, null, true]);
  });

  it("begin with the instruction both agents got", () => {
    expect(said("codex/b")).toEqual([1, 4]);
  });

  it("begin with it also when the first thing after it is another message of the person", () => {
    const next = made(6, "prompt", at(2.5), { call: "codex/b", actor: "codex" });
    const own = trackOf(build([...events, next], null, []), "prompt:1")!;
    expect(saidIn(eventsOf(own), "codex/b").map(({ id }) => id)).toEqual([1, 6, 4]);
  });

  it("have the instruction once when it was recorded for each agent", () => {
    const text = events[0]!.text;
    const again = made(6, "prompt", at(0.1), { call: "codex/b", actor: "codex", text });
    const both = [...events, again];
    const own = trackOf(build(both, null, []), "prompt:1")!;
    expect(saidIn(eventsOf(own), "codex/b").map(({ id }) => id)).toEqual([6, 4]);
  });

  it("have what LEMON gave to a conversation that began in the place of another one", () => {
    const [one, two, three] = ["codex/1", "codex/2", "codex/3"] as const;
    const other = "claude-code/b";
    const by = (call: CallId) => ({ call, actor: "codex" }) as const;
    const events = [
      made(1, "prompt", at(0), { ...by(one), calls: [one, other] }),
      made(2, "message", at(1), by(one)),
      made(3, "prompt", at(2), { ...by(one), calls: [one] }),
      made(4, "prompt", at(3), { ...by(one), calls: [one, two] }),
      // Neither did this one arrive, nor was that one begun with.
      made(5, "prompt", at(4), { ...by(one), calls: [], stopped: at(4) }),
      made(6, "prompt", at(5), { ...by(one), calls: [one], unsure: "start" }),
      made(7, "message", at(6), by(two)),
      made(8, "prompt", at(7), { ...by(two), calls: [two, three] }),
      made(9, "message", at(8), by(three)),
      made(10, "prompt", at(9), { ...by(three), calls: [three] }),
      // The other agent of the Run had words of its own.
      made(11, "prompt", at(10), { call: other, calls: [other] }),
    ];
    const of = (call: CallId, isGiven: boolean) =>
      saidIn(events, call).flatMap(({ id, given = false }) => (given === isGiven ? [id] : []));
    expect([of(one, true), of(one, false)]).toEqual([[], [1, 2, 3, 4, 5, 6]]);
    expect([of(two, true), of(two, false)]).toEqual([
      [1, 3, 4],
      [7, 8],
    ]);
    expect([of(three, true), of(three, false)]).toEqual([
      [1, 3, 4, 8],
      [9, 10],
    ]);
    expect([of(other, true), of(other, false)]).toEqual([[1], [11]]);
  });

  it("keep the instruction given to such a conversation when the person writes the same again", () => {
    const [one, two] = ["codex/1", "codex/2"] as const;
    const by = (call: CallId) => ({ call, actor: "codex" }) as const;
    const text = coded("Read the notes.");
    const events = [
      made(1, "prompt", at(0), { ...by(one), calls: [one, two], text }),
      made(2, "message", at(1), by(two)),
      made(3, "prompt", at(2), { ...by(two), calls: [two], text }),
    ];
    const said = saidIn(events, two).map(({ id, given = false }) => [id, given]);
    expect(said).toEqual([
      [1, true],
      [2, false],
      [3, false],
    ]);
  });

  it("say which of them the agent never got", () => {
    const events = [
      made(1, "prompt", at(0), { calls: ["claude-code/a"] }),
      made(2, "prompt", at(1), { calls: [], stopped: at(1) }),
    ];
    expect(saidIn(events, "claude-code/a").map(({ id, lost }) => [id, lost ?? false])).toEqual([
      [1, false],
      [2, true],
    ]);
  });
});

describe("a message on its way", () => {
  const told = (id: number, who: "codex" | null = null) => ({
    ...{ id, at: id, who },
    text: coded(""),
  });
  const sending = (id: string, after: number, event: number | null = null) => ({
    id,
    after,
    event,
  });
  const left = (all: ReturnType<typeof sending>[], said: ReturnType<typeof told>[]) => {
    const recorded = recordedAs(all, said);
    return all.filter((one) => one.event === null && !recorded.has(one)).map(({ id }) => id);
  };

  it("is there until the host has a newer message of the person", () => {
    expect(left([sending("x", 5)], [told(5)])).toEqual(["x"]);
    expect(left([sending("x", 5)], [told(5), told(6, "codex")])).toEqual(["x"]);
    expect(left([sending("x", 5)], [told(5), told(7)])).toEqual([]);
  });

  it("stays when what came is an answer to a question", () => {
    const answer = { ...told(6), answers: true as const };
    expect(left([sending("x", 5)], [told(5), answer])).toEqual(["x"]);
    expect(left([sending("x", 5)], [told(5), answer, told(7)])).toEqual([]);
  });

  it("stays when what came was written to the conversation before it", () => {
    const given = { ...told(6), given: true as const };
    expect(left([sending("x", 5)], [told(5), given])).toEqual(["x"]);
    expect(left([sending("x", 5)], [told(5), given, told(7)])).toEqual([]);
  });

  it("goes one for one, the first first", () => {
    expect(left([sending("x", 5), sending("y", 5)], [told(7)])).toEqual(["y"]);
    expect(left([sending("x", 5), sending("y", 5)], [told(7), told(8)])).toEqual([]);
    // The first one has its event already: it is not that of the second.
    expect(left([sending("x", 5, 7), sending("y", 5)], [told(7)])).toEqual(["y"]);
    const [x, y] = [sending("x", 5, 7), sending("y", 5)];
    expect(recordedAs([x, y], [told(7), told(8)])).toEqual(new Map([[y, 8]]));
  });
});

describe("the file a task is about", () => {
  it("begins an empty text", () => {
    expect(withFile("", "src/a.ts")).toBe("src/a.ts: ");
    expect(withFile("  \n", "src/a.ts")).toBe("src/a.ts: ");
  });

  it("follows what was typed before, once", () => {
    expect(withFile("Fix the sum", "src/a.ts")).toBe("Fix the sum\nsrc/a.ts: ");
    expect(withFile("Fix src/a.ts now", "src/a.ts")).toBe("Fix src/a.ts now");
  });
});
