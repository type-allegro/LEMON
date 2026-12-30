import { describe, expect, it } from "vitest";
import type { AppRequest, Call, Project } from "../../shared/app.ts";
import type { Plan } from "../../shared/plan.ts";
import { Follow } from "./follow.ts";

const call = (id: string, called: number, more: Partial<Call> = {}) =>
  ({ id, called, project: "p", origin: "called", agent: id.split("/")[0], ...more }) as Call;
const request = (id: string, at: number, more: Partial<AppRequest> = {}) =>
  ({ id, at, project: "p", state: "open", where: "both", ...more }) as AppRequest;
const plan = (id: string, state: Plan["state"], updated: number, total = 3) =>
  ({ id, state, updated, percent: { total } }) as Plan;

describe("the calls of the state", () => {
  it("bring nothing forward when they were there before the window", () => {
    const follow = new Follow(100);
    const calls = [call("codex/1", 40), call("codex/2", 99)];
    expect(follow.take({ seq: 1, calls })).toMatchObject({ call: null, forward: false });
    expect(follow.take({ seq: 2, calls })).toMatchObject({ call: null, forward: false });
  });

  it("show the newest of those that are new, once", () => {
    const follow = new Follow(100);
    const calls = [call("codex/1", 110), call("claude-code/2", 120), call("codex/3", 90)];
    const seen = follow.take({ seq: 1, calls });
    expect(seen).toMatchObject({ call: { id: "claude-code/2" }, forward: true });
    expect(seen.called.sort()).toEqual(["claude-code", "codex"]);
    expect(follow.take({ seq: 2, calls }).call).toBeNull();
    // The same conversation calls again.
    const again = [call("codex/1", 130), call("claude-code/2", 120)];
    expect(follow.take({ seq: 3, calls: again })).toMatchObject({ call: { id: "codex/1" } });
  });

  it("show the one the program was started for, also when it came before the window", () => {
    const follow = new Follow(100);
    expect(follow.want({ id: "codex/1", at: 60 })).toBeNull();
    expect(follow.take({ seq: 1 }).call).toBeNull();
    expect(follow.take({ seq: 2, calls: [] }).call).toBeNull();
    const seen = follow.take({ seq: 3, calls: [call("codex/1", 60), call("codex/2", 50)] });
    expect(seen).toMatchObject({ call: { id: "codex/1" }, forward: false, called: ["codex"] });
    expect(follow.take({ seq: 4, calls: [call("codex/1", 60)] }).call).toBeNull();
    // A second start finds it at once, before the host tells of the new call.
    expect(follow.want({ id: "codex/1", at: 110 })?.id).toBe("codex/1");
  });

  it("prefer a new call to the one that was waited for", () => {
    const follow = new Follow(100);
    follow.want({ id: "codex/1", at: 60 });
    follow.take({ seq: 1, calls: [call("codex/2", 120)] });
    const seen = follow.take({ seq: 2, calls: [call("codex/2", 120), call("codex/1", 60)] });
    expect(seen.call).toBeNull();
  });

  it("show the last one, in whatever order the programs of the hooks start", () => {
    const [first, last] = [call("codex/1", 60), call("claude-code/2", 70)];
    const both = { seq: 1, calls: [first, last] };
    for (const order of [
      [first, last],
      [last, first],
    ]) {
      const follow = new Follow(100);
      for (const { id, called } of order)
        if (!follow.isLate({ id, at: called }, 90))
          expect(follow.want({ id, at: called })).toBeNull();
      expect(follow.take({ seq: 0, calls: [first] }).call).toBeNull();
      expect(follow.take(both).call?.id).toBe(last.id);
      // The program of the first one comes when the last one is on screen.
      expect(follow.isLate({ id: first.id, at: first.called }, 90)).toBe(true);
      expect(follow.isLate({ id: last.id, at: last.called }, 90)).toBe(true);
      expect(follow.take(both).call).toBeNull();
      // The person calls from there again. The host tells of it when it is on screen.
      expect(follow.isLate({ id: first.id, at: 110 }, 111)).toBe(false);
      expect(follow.want({ id: first.id, at: 110 })?.id).toBe(first.id);
      const again = { seq: 3, calls: [call(first.id, 110), last] };
      expect(follow.take(again)).toMatchObject({ call: null, forward: false });
    }
  });

  it("show a call that is wanted before an earlier one that is new", () => {
    const follow = new Follow(100);
    follow.want({ id: "codex/1", at: 130 });
    const calls = [call("claude-code/2", 120), call("codex/1", 60)];
    expect(follow.take({ seq: 1, calls }).call?.id).toBe("codex/1");
  });

  it("show one that came between the call the program was started for and its start", () => {
    const follow = new Follow(250);
    follow.want({ id: "codex/1", at: 100 });
    // Its hook found this window open and started no program.
    const calls = [call("codex/1", 100), call("claude-code/2", 240), call("codex/3", 90)];
    expect(follow.take({ seq: 1, calls }).call?.id).toBe("claude-code/2");
    expect(follow.take({ seq: 2, calls }).call).toBeNull();
  });

  it("are new after the clock was set back too", () => {
    const follow = new Follow(1_000);
    const [first, second] = [call("codex/1", 990), call("codex/2", 1_010)];
    expect(follow.take({ seq: 1, calls: [first, second] }, 1_011).call?.id).toBe("codex/2");
    // By the new clock it is 500. A conversation calls that is not known, and one that is.
    const third = call("claude-code/3", 510);
    expect(follow.take({ seq: 2, calls: [first, second, third] }, 511)).toMatchObject({
      call: { id: "claude-code/3" },
      forward: true,
    });
    expect(follow.take({ seq: 3, calls: [first, second, third] }, 512).call).toBeNull();
    const again = call("codex/2", 520);
    expect(follow.take({ seq: 4, calls: [first, again, third] }, 521).call?.id).toBe("codex/2");
    // The program of a hook that did not reach the host.
    expect(follow.isLate({ id: "codex/1", at: 530 }, 531)).toBe(false);
    expect(follow.want({ id: "codex/1", at: 530 })?.id).toBe("codex/1");
    expect(follow.isLate({ id: "codex/2", at: 520 }, 532)).toBe(true);
  });

  it("do not show again what was started in the window", () => {
    const follow = new Follow(100);
    const calls = [call("codex/1", 120, { origin: "app" })];
    expect(follow.take({ seq: 1, calls })).toMatchObject({ call: null, forward: false });
  });
});

describe("a conversation that joined", () => {
  const project = (called: number) => ({ id: "p", called }) as Project;
  const first = call("codex/1", 110);

  it("brings nothing forward, alone or beside a call", () => {
    const follow = new Follow(100);
    follow.take({ seq: 1, projects: [project(110)], calls: [first] });
    const joined = call("claude-code/2", 120);
    const nothing = { call: null, forward: false, called: [] };
    expect(follow.take({ seq: 2, calls: [joined, first] })).toMatchObject(nothing);
    const other = call("codex/3", 130);
    const calls = [call("claude-code/4", 140), other, joined, first];
    const seen = follow.take({ seq: 3, projects: [project(130)], calls });
    expect(seen).toMatchObject({ call: other, forward: true, called: ["codex"] });
  });

  it("brings the window forward when the person calls in it", () => {
    const follow = new Follow(100);
    follow.take({ seq: 1, projects: [project(110)], calls: [first] });
    follow.take({ seq: 2, calls: [call("claude-code/2", 120), first] });
    const called = call("claude-code/2", 130);
    const seen = follow.take({ seq: 3, projects: [project(130)], calls: [called, first] });
    expect(seen).toMatchObject({ call: called, forward: true });
  });
});

describe("the requests of the state", () => {
  it("are told once, and only those that came while the window was there", () => {
    const follow = new Follow(100);
    const old = request("a", 50);
    expect(follow.take({ seq: 1, requests: [old] }).asked).toEqual([]);
    const fresh = request("b", 150);
    expect(follow.take({ seq: 2, requests: [old, fresh] }).asked).toEqual([fresh]);
    expect(follow.take({ seq: 3, requests: [old, fresh] }).asked).toEqual([]);
    expect(follow.take({ seq: 4 }).asked).toEqual([]);
  });

  it("are not told when they ended already or wait in the terminal alone", () => {
    const follow = new Follow(100);
    const requests = [
      request("a", 150, { state: "ended" }),
      request("b", 150, { where: "terminal" }),
    ];
    expect(follow.take({ seq: 1, requests }).asked).toEqual([]);
    expect(follow.request("a")?.state).toBe("ended");
    follow.take({ seq: 2, requests: [] });
    expect(follow.request("a")).toBeUndefined();
  });
});

describe("the plan of a project", () => {
  it("is told when it is finished, once", () => {
    const follow = new Follow(100);
    expect(follow.takePlan("p", plan("1", "active", 110))).toBeNull();
    expect(follow.takePlan("p", undefined)).toBeNull();
    expect(follow.takePlan("p", plan("1", "done", 120))?.id).toBe("1");
    expect(follow.takePlan("p", plan("1", "done", 130))).toBeNull();
    // Work was found that is left, and it is finished again.
    expect(follow.takePlan("p", plan("1", "active", 140))).toBeNull();
    expect(follow.takePlan("p", plan("1", "done", 150))?.id).toBe("1");
  });

  it("is not finished without a step that counts, also when an older host said so", () => {
    const follow = new Follow(100);
    expect(follow.takePlan("p", plan("1", "active", 110))).toBeNull();
    // Every step was dropped.
    expect(follow.takePlan("p", plan("1", "active", 120, 0))).toBeNull();
    expect(follow.takePlan("p", plan("1", "done", 130, 0))).toBeNull();
    expect(follow.takePlan("p", plan("1", "done", 140))?.id).toBe("1");
  });

  it("is told when the person starts one whose steps are all finished", () => {
    const follow = new Follow(100);
    expect(follow.takePlan("p", plan("1", "proposed", 110))).toBeNull();
    expect(follow.takePlan("p", plan("1", "done", 120))?.id).toBe("1");
  });

  it("is not told when it was finished before the window, and is when nobody saw it before", () => {
    const follow = new Follow(100);
    expect(follow.takePlan("p", plan("1", "done", 90))).toBeNull();
    expect(follow.takePlan("q", plan("2", "done", 110))?.id).toBe("2");
    expect(follow.takePlan("p", null)).toBeNull();
    expect(follow.takePlan("p", plan("3", "done", 120))?.id).toBe("3");
  });
});
