// What the part `Projects` says of each project and each paired computer, which plans it reads, and
// which host a plan gives way on (docs/desktop.md section 14.13, docs/inside.md section 9.3).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Computer } from "../../../shared/bridge.ts";
import type { Plan } from "../../../shared/plan.ts";
import { startData, useData } from "../../state/data.ts";
import { listen } from "../../state/events.ts";
import { useFar } from "../../state/far.ts";
import { useShell } from "../../state/shell.ts";
import {
  computer,
  fakeBridge,
  plan,
  project,
  settings,
  state,
  type FakeBridge,
} from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import {
  askKeep,
  followPlans,
  forget,
  keepPlan,
  rowsOf,
  sharedOf,
  useAsked,
  type Line,
} from "./projects.ts";

const NOW = new Date(2026, 11, 29, 14, 31).getTime();
const NAS = computer("nas", 1);
const STUDIO = computer("studio", 2);
const SELF = { computer: "h-00000000000000ff", name: "laptop" };
const [REPO, OTHER] = ["a".repeat(40), "b".repeat(40)];

let bridge: FakeBridge;
let stops: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  forget();
  bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  stops = [startData(), listen()];
});
afterEach(() => {
  stops.forEach((stop) => stop());
  vi.useRealTimers();
});

const openTo = (one: Computer | null) =>
  bridge.open().filter((asked) => asked.computer === (one?.ref ?? null));
const only = (one: Computer | null) => {
  const [asked, ...more] = openTo(one);
  expect(more).toEqual([]);
  if (!asked) throw new Error("nothing was asked");
  return asked;
};
const tell = (...computers: Computer[]) =>
  bridge.send({ type: "computers", computers, offer: null, self: SELF });
const news = (one: Computer, seq: number) =>
  bridge.send({ type: "farNews", computer: one.ref, seq });
const answerAll = async () => {
  for (let asked = bridge.open()[0]; asked; asked = bridge.open()[0])
    await asked.answer(asked.method === "plan.show" ? null : { seq: 1 });
};

/** This computer has `one` and `two`, `nas` the projects that are given, and another one is on screen. */
async function start(theirs = [project("far-one", { repo: REPO })], seq = 7) {
  bridge.send({ type: "settings", settings: settings({ project: "plain" }) });
  bridge.host("ready");
  const projects = [
    project("one", { repo: REPO }),
    project("two", { repo: OTHER, called: 9 }),
    project("plain", { repo: null }),
  ];
  await only(null).answer(state(5, { projects }));
  tell(NAS);
  news(NAS, seq);
  await only(NAS).answer(state(seq, { projects: theirs }));
  expect(bridge.open()).toEqual([]);
}
const setPlans = (one: Computer, plans: Record<string, Plan | null>) =>
  useFar.setState(({ computers }) => ({
    computers: { ...computers, [one.ref]: { ...computers[one.ref]!, plans } },
  }));
/** The lines of `one` as the page has them, with these plans here. */
const linesOf = (plans: Record<string, Plan | null> | null, id = "one"): Line[] => {
  const { projects } = useData.getState();
  const rows = rowsOf(projects, useShell.getState().computers, useFar.getState(), plans);
  return rows.find((row) => row.project.id === id)?.lines ?? [];
};
const mine = plan("mine", []);
const theirs = plan("theirs", []);
const gone = (one: Plan): Plan => ({ ...one, state: "replaced" });
const list = (one: Plan): Plan => ({ ...one, from: "todo" });

describe("what a line says", () => {
  it.each<[string, Plan | null, Plan | null, Line["plan"]]>([
    ["no plan", null, null, null],
    ["a plan here", mine, null, "here"],
    ["a plan there", null, theirs, "there"],
    ["a plan on both", mine, theirs, "both"],
    ["one that gave way here", gone(mine), theirs, "there"],
    ["one that gave way there", mine, gone(theirs), "here"],
    ["a to-do list there", mine, list(theirs), "here"],
    ["to-do lists alone", list(mine), list(theirs), null],
  ])("is where the plan is: %s", async (_name, own, other, expected) => {
    await start();
    setPlans(NAS, { "far-one": other });
    expect(linesOf({ one: own })).toMatchObject([
      { has: "project", away: null, plan: expected, computer: { computer: NAS.ref, name: "nas" } },
    ]);
  });

  it("is nothing of a plan before both computers were asked", async () => {
    await start();
    expect(linesOf({ one: mine })).toMatchObject([{ has: "project", plan: null }]);
    setPlans(NAS, { "far-one": theirs });
    expect(linesOf(null)).toMatchObject([{ has: "project", plan: null }]);
  });

  it("is that the other computer does not have it, or that nothing was read", async () => {
    await start();
    tell(NAS, STUDIO);
    expect(linesOf({}, "two").map(({ has }) => has)).toEqual(["nothing", "unread"]);
    tell({ ...NAS, state: "refused" }, STUDIO);
    expect(linesOf({}, "two").map(({ has }) => has)).toEqual(["unread", "unread"]);
  });

  it("is what was read last while the computer is away, with its time", async () => {
    await start();
    setPlans(NAS, { "far-one": theirs });
    vi.setSystemTime(NOW + 60_000);
    tell({ ...NAS, state: "away" }, { ...STUDIO, state: "away" });
    expect(linesOf({ one: mine })).toMatchObject([
      { has: "project", away: NOW, plan: "both" },
      { has: "unread", away: null },
    ]);
    expect(linesOf({}, "two")).toMatchObject([{ has: "nothing", away: NOW }, { has: "unread" }]);
  });

  it("is there for each project with a repository, by name", async () => {
    await start();
    const projects = [
      project("z", { name: "zoo", repo: REPO, called: 9 }),
      project("n", { name: "none", repo: null }),
      project("o", { name: "old" }),
      project("b", { name: "app", above: "work", root: "/work/app", repo: OTHER }),
      project("a", { name: "app", above: "home", root: "/home/app", repo: REPO, called: 1 }),
    ];
    const far = useFar.getState();
    expect(rowsOf(projects, [NAS], far, {}).map((row) => row.project.id)).toEqual(["a", "b", "z"]);
    expect(sharedOf(projects, far).map(({ id }) => id)).toEqual(["z", "a"]);
  });
});

describe("the plans there", () => {
  it("are read one after the other for the projects both have, and not for the others", async () => {
    await start([
      project("far-one", { repo: REPO }),
      project("strange", { repo: "c".repeat(40) }),
      project("plain", { repo: null }),
      project("far-two", { repo: OTHER }),
    ]);
    const before = bridge.asked.length;
    const stop = followPlans();
    for (const id of ["far-one", "far-two"]) {
      expect(only(NAS)).toMatchObject({ method: "plan.show", params: { workspace: id } });
      await only(NAS).answer(plan(`of-${id}`, []));
    }
    expect(useFar.getState().computers[NAS.ref]?.plans["far-two"]?.id).toBe("of-far-two");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bridge.asked, "nothing by the clock").toHaveLength(before + 2);
    stop();
  });

  it("are read again at its news, at most once a second, and not once the page is closed", async () => {
    await start();
    const stop = followPlans();
    await only(NAS).answer(null);
    for (const seq of [8, 9]) {
      news(NAS, seq);
      const [state] = openTo(NAS).filter(({ method }) => method === "app.state");
      await state?.answer({ seq });
    }
    await vi.advanceTimersByTimeAsync(990);
    expect(openTo(NAS)).toEqual([]);
    await vi.advanceTimersByTimeAsync(10);
    expect(only(NAS).method).toBe("plan.show");
    await only(NAS).answer(null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(openTo(NAS)).toEqual([]);
    stop();
    news(NAS, 10);
    await only(NAS).answer({ seq: 10 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(openTo(NAS)).toEqual([]);
  });

  it("wait for the next news when a host does not say them", async () => {
    await start(["a", "b"].map((id) => project(id, { repo: REPO })));
    const stop = followPlans();
    await only(NAS).refuse("internal", "It failed.");
    const before = bridge.asked.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bridge.asked, "nothing by the clock").toHaveLength(before);
    news(NAS, 8);
    await only(NAS).answer({ seq: 8 });
    expect(only(NAS)).toMatchObject({ method: "plan.show", params: { workspace: "a" } });
    stop();
  });

  it("are not asked of a computer that is away, and again once it is back", async () => {
    await start();
    const stop = followPlans();
    await only(NAS).refuse("away", "nas is not connected.");
    tell({ ...NAS, state: "away" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(openTo(NAS)).toEqual([]);
    tell(NAS);
    await vi.advanceTimersByTimeAsync(5000);
    news(NAS, 7);
    const back = openTo(NAS).filter(({ method }) => method === "app.state");
    await back[0]?.answer(state(7, { projects: [project("far-one", { repo: REPO })] }));
    expect(only(NAS).method).toBe("plan.show");
    stop();
  });
});

describe("the choice", () => {
  const both = async (there = [project("far-one", { repo: REPO })]) => {
    await start(there);
    setPlans(NAS, Object.fromEntries(there.map(({ id }) => [id, plan(`of-${id}`, [])])));
    const [line] = linesOf({ one: mine });
    if (line?.plan !== "both") throw new Error("both have a plan");
    return line;
  };
  const asked = () =>
    bridge.asked
      .filter(({ method }) => method === "plan.yield")
      .map(({ computer, params: { project, to } }) => ({ computer, project, to }));

  it("of the plan here has the other host give way to this computer", async () => {
    const line = await both();
    askKeep(line.key, "here");
    expect(asked()).toEqual([]);
    const done = keepPlan("one", line);
    expect(useAsked.getState()).toMatchObject({ line: line.key, isGoing: true });
    expect(asked()).toEqual([{ computer: NAS.ref, project: "far-one", to: SELF }]);
    await only(NAS).answer({});
    // What it has now is read at once.
    expect(only(NAS)).toMatchObject({ method: "plan.show", params: { workspace: "far-one" } });
    await only(NAS).answer(gone(theirs));
    await done;
    expect(linesOf({ one: mine })).toMatchObject([{ plan: "here" }]);
  });

  it("of the plan there has this host give way to that computer", async () => {
    const line = await both();
    askKeep(line.key, "there");
    void keepPlan("one", line);
    const to = { computer: NAS.ref, name: "nas" };
    expect(asked()).toEqual([{ computer: null, project: "one", to }]);
  });

  it("of the plan here has each folder of that repository give way there", async () => {
    const line = await both(["a", "b"].map((id) => project(id, { repo: REPO })));
    askKeep(line.key, "here");
    const done = keepPlan("one", line);
    await answerAll();
    await done;
    expect(asked().map((one) => [one.computer, one.project])).toEqual([
      [NAS.ref, "a"],
      [NAS.ref, "b"],
    ]);
    const changes = bridge.asked.flatMap(({ method, params }) =>
      method === "plan.yield" ? [params.change] : [],
    );
    expect(new Set(changes).size).toBe(2);
  });

  it("stays open with the words of the host that refused it", async () => {
    const line = await both();
    askKeep(line.key, "here");
    const done = keepPlan("one", line);
    // One press is enough, and another line waits for its end.
    void keepPlan("one", line);
    askKeep("another", "there");
    expect(asked()).toHaveLength(1);
    await only(NAS).refuse("conflict", "This computer is not paired there.");
    await done;
    expect(useAsked.getState()).toMatchObject({
      ...{ line: line.key, keep: "here", isGoing: false },
      problem: { message: "This computer is not paired there." },
    });
    expect(openTo(NAS)).toEqual([]);
  });

  it("asks nobody while this computer has no name on the others", async () => {
    const line = await both();
    useShell.setState({ self: null });
    askKeep(line.key, "here");
    await keepPlan("one", line);
    expect(asked()).toEqual([]);
    expect(useAsked.getState().isGoing).toBe(false);
  });
});
