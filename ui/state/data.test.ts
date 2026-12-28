// What the host tells the window: one question at a time, the newest answer wins (section 9.1).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentPlan, openRequests, startData, useData } from "./data.ts";
import { listen } from "./events.ts";
import { useShell } from "./shell.ts";
import {
  call,
  fakeBridge,
  plan,
  project,
  request,
  settings,
  settle,
  state,
  step,
  type FakeBridge,
} from "./testing.ts";
import { useView } from "./view.ts";

let bridge: FakeBridge;
let stops: (() => void)[] = [];

beforeEach(() => {
  stops.forEach((stop) => stop());
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  stops = [startData(), listen()];
});

const data = () => useData.getState();
const questions = () => bridge.asked.filter((asked) => asked.method === "app.state");
const open = () => {
  const [only, ...more] = bridge.open();
  expect(more).toEqual([]);
  if (!only) throw new Error("nothing was asked");
  return only;
};

describe("the first answer", () => {
  it("is asked for when the host is ready, and whole", async () => {
    expect(questions()).toHaveLength(0);
    expect(data().state).toBe("loading");
    bridge.host("ready");
    expect(open().params).toEqual({});
    await open().answer(state(5));
    expect(data()).toMatchObject({ seq: 5, state: "ready", problem: null });
    expect(data().projects.map((p) => p.id)).toEqual(["one"]);
  });

  it("asks at once for the project of the last time", async () => {
    bridge.send({ type: "settings", settings: settings({ project: "two" }) });
    bridge.host("ready");
    expect(open().params).toEqual({ project: "two" });
  });

  it("asks for the plan of the newest project when none was on screen", async () => {
    bridge.host("ready");
    const projects = [project("one", { called: 1 }), project("two", { called: 9 })];
    await open().answer(state(5, { projects }));
    expect(useView.getState().project).toBe("two");
    expect(open().params).toEqual({ project: "two" });
  });

  it("that fails is told apart from an empty one", async () => {
    bridge.host("ready");
    await open().refuse("internal", "The store is damaged.");
    expect(data()).toMatchObject({
      state: "failed",
      problem: { message: "The store is damaged." },
    });
    bridge.send({ type: "news", seq: 1 });
    await open().answer(state(1, { projects: [] }));
    expect(data()).toMatchObject({ state: "ready", problem: null, projects: [] });
  });
});

describe("news", () => {
  beforeEach(async () => {
    bridge.send({ type: "settings", settings: settings({ project: "one" }) });
    bridge.host("ready");
    await open().answer(
      state(5, { calls: [call("a")], requests: [request("r")], plan: plan("p", [step("a")]) }),
    );
  });

  it("keeps what the host says of its records until it says something else", async () => {
    const full = { code: "records.full", args: {}, text: "The disk is full." };
    bridge.send({ type: "news", seq: 6 });
    await open().answer({ seq: 6, records: full });
    expect(data().records).toEqual(full);
    bridge.send({ type: "news", seq: 7 });
    await open().answer({ seq: 7 });
    expect(data().records).toEqual(full);
    bridge.send({ type: "news", seq: 8 });
    await open().answer({ seq: 8, records: null });
    expect(data().records).toBeNull();
  });

  it("asks only for what changed after the last answer", async () => {
    bridge.send({ type: "news", seq: 6 });
    expect(open().params).toEqual({ project: "one", after: 5 });
  });

  it("leaves the parts that did not come as they are", async () => {
    const before = data();
    bridge.send({ type: "news", seq: 6 });
    await open().answer({ seq: 6, requests: [] });
    expect(data().requests).toEqual([]);
    expect(data().projects).toBe(before.projects);
    expect(data().calls).toBe(before.calls);
    expect(currentPlan()).toBe(before.plans.one);
  });

  it("never has two questions under way, and asks once more for all that came meanwhile", async () => {
    bridge.send({ type: "news", seq: 6 });
    bridge.send({ type: "news", seq: 7 });
    bridge.send({ type: "news", seq: 8 });
    expect(bridge.open()).toHaveLength(1);
    await open().answer({ seq: 6 });
    expect(open().params).toEqual({ project: "one", after: 6 });
    await open().answer({ seq: 8 });
    expect(bridge.open()).toEqual([]);
    expect(questions()).toHaveLength(3);
  });

  it("asks nothing when the answer had it already", async () => {
    bridge.send({ type: "news", seq: 6 });
    bridge.send({ type: "news", seq: 7 });
    await open().answer({ seq: 7 });
    bridge.send({ type: "news", seq: 7 });
    expect(bridge.open()).toEqual([]);
  });

  it("keeps the same step for everybody who reads one that did not change", async () => {
    const two = plan("p", [step("a"), step("b")]);
    bridge.send({ type: "news", seq: 6 });
    await open().answer({ seq: 6, plan: two });
    const b = currentPlan()?.steps[1];
    bridge.send({ type: "news", seq: 7 });
    await open().answer({ seq: 7, plan: plan("p", [step("a", { state: "doing" }), step("b")]) });
    expect(currentPlan()?.steps[0]?.state).toBe("doing");
    expect(currentPlan()?.steps[1]).toBe(b);
  });
});

describe("another project", () => {
  const projects = [project("one"), project("two")];
  beforeEach(async () => {
    bridge.send({ type: "settings", settings: settings({ project: "one" }) });
    bridge.host("ready");
    await open().answer(state(5, { projects, plan: plan("first", []) }));
  });

  it("is asked for whole, and never shows the plan of the one before", async () => {
    useView.getState().showProject("two");
    expect(currentPlan()).toBeUndefined();
    expect(open().params).toEqual({ project: "two" });
    await open().answer(state(5, { projects, plan: plan("second", []) }));
    expect(currentPlan()?.id).toBe("second");
  });

  it("has the last word when it is chosen while an answer is on its way", async () => {
    bridge.send({ type: "news", seq: 6 });
    useView.getState().showProject("two");
    await open().answer({ seq: 6, plan: plan("changed", []) });
    expect(currentPlan()).toBeUndefined();
    expect(data().plans.one?.id).toBe("changed");
    expect(open().params).toEqual({ project: "two" });
    await open().answer(state(6, { projects, plan: null }));
    expect(currentPlan()).toBe(null);
  });

  it("comes by itself with a call, and with its request open", async () => {
    bridge.send({ type: "show", project: "two", call: "codex/x", request: "r9" });
    expect(useView.getState()).toMatchObject({ project: "two", request: "r9" });
    expect(open().params).toEqual({ project: "two" });
  });

  it("takes the place of one that was removed", async () => {
    bridge.send({ type: "news", seq: 6 });
    await open().answer({ seq: 6, projects: [project("two")] });
    expect(useView.getState().project).toBe("two");
    expect(open().params).toEqual({ project: "two" });
  });
});

describe("a host that goes away", () => {
  beforeEach(async () => {
    bridge.host("ready");
    await open().answer(state(5, { requests: [request("r")] }));
    await open().answer(state(5, { requests: [request("r")] }));
  });

  it("leaves the last state, and is asked for everything when it is back", async () => {
    bridge.host("away");
    expect(data()).toMatchObject({ state: "ready", seq: 5 });
    expect(data().requests).toHaveLength(1);
    bridge.send({ type: "news", seq: 9 });
    expect(bridge.open()).toEqual([]);
    bridge.host("ready");
    expect(open().params).toEqual({ project: "one" });
    await open().answer(state(3));
    expect(data()).toMatchObject({ seq: 3, requests: [] });
  });

  it("cannot hold up the next one with a question it never answered", async () => {
    bridge.send({ type: "news", seq: 6 });
    const lost = open();
    bridge.host("away");
    bridge.host("ready");
    const next = bridge.open().find((asked) => asked !== lost);
    expect(next?.params).toEqual({ project: "one" });
    await next?.answer(state(7, { requests: [] }));
    await lost.answer(state(6, { requests: [request("old")] }));
    expect(data()).toMatchObject({ seq: 7, requests: [] });
  });
});

describe("what the window reads of it", () => {
  it("has the open requests of every project from the oldest", async () => {
    bridge.send({ type: "settings", settings: settings({ project: "one" }) });
    bridge.host("ready");
    await open().answer(
      state(5, {
        projects: [project("one"), project("two")],
        requests: [
          request("late", { at: 9 }),
          request("gone", { at: 1, state: "ended" }),
          request("early", { at: 2, project: "two" }),
        ],
      }),
    );
    await settle();
    expect(openRequests(data()).map((r) => r.id)).toEqual(["early", "late"]);
    expect(openRequests(data())).toBe(openRequests(data()));
  });
});
