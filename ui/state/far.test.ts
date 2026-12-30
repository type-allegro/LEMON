// What the page reads of the paired computers (docs/inside.md section 9.3): one question at a time for
// each, at its news, and one plan for a repository.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../../shared/app.ts";
import type { Computer } from "../../shared/bridge.ts";
import type { Plan } from "../../shared/plan.ts";
import { currentPlan, startData, useData } from "./data.ts";
import { listen } from "./events.ts";
import {
  askAt,
  callKey,
  keyOf,
  ofKey,
  ofProject,
  placeAt,
  readPlan,
  useFar,
  type Place,
} from "./far.ts";
import { useShell } from "./shell.ts";
import {
  call,
  computer,
  fakeBridge,
  plan,
  project,
  request,
  settings,
  state,
  step,
  type FakeBridge,
} from "./testing.ts";
import { useView } from "./view.ts";

const NOW = new Date(2026, 11, 29, 14, 31).getTime();
const MINUTE = 60_000;
const NAS = computer("nas", 1);
const STUDIO = computer("studio", 2);
const SELF = { computer: "h-00000000000000ff", name: "laptop" };
const REPO = "a".repeat(40);
const OTHER = "b".repeat(40);

let bridge: FakeBridge;
let stops: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  stops = [startData(), listen()];
});
afterEach(() => {
  stops.forEach((stop) => stop());
  vi.useRealTimers();
});

const far = () => useFar.getState();
/** The conversations that paired computers have of the project on screen. */
const callsHere = () => ofProject(far().calls, useView.getState().project);
/** The questions to this computer that have no answer yet. */
const openTo = (one: Computer) => bridge.open().filter(({ computer }) => computer === one.ref);
const paramsTo = (one: Computer) => openTo(one).map(({ params }) => params);
const only = (one: Computer) => {
  const [asked, ...more] = openTo(one);
  expect(more).toEqual([]);
  if (!asked) throw new Error(`nothing was asked of ${one.name}`);
  return asked;
};
const tell = (...computers: Computer[]) =>
  bridge.send({ type: "computers", computers, offer: null, self: SELF });
const news = (one: Computer, seq: number) =>
  bridge.send({ type: "farNews", computer: one.ref, seq });

/** The host of this computer says this, and shows the project `one`. */
async function here(change: Partial<AppState> = {}, shown = "one") {
  bridge.send({ type: "settings", settings: settings({ project: shown }) });
  bridge.host("ready");
  await bridge
    .open()[0]!
    .answer(state(5, { projects: [project("one", { repo: REPO })], ...change }));
}
/** What a computer has: the same repository in a folder of its own. */
const there = (seq: number, change: Partial<AppState> = {}) =>
  state(seq, { projects: [project("far-one", { repo: REPO })], ...change });
/** Reads a computer whole: its lists first, and then the plan of the project that is on screen. */
async function read(one: Computer, answer: AppState) {
  news(one, answer.seq);
  const { plan: _, ...lists } = answer;
  await only(one).answer(lists);
  if (openTo(one).length > 0) await only(one).answer(answer);
  expect(openTo(one)).toEqual([]);
}

describe("reading a paired computer", () => {
  beforeEach(() => here());

  it("begins with its first news, and is whole", async () => {
    tell(NAS);
    expect(openTo(NAS)).toEqual([]);
    news(NAS, 7);
    expect(only(NAS)).toMatchObject({ method: "app.state", params: {} });
    expect(far().computers).toEqual({});
    await only(NAS).answer(state(7, { projects: [project("else", { repo: OTHER })] }));
    expect(far().computers[NAS.ref]).toMatchObject({ seq: 7, at: NOW });
    expect(openTo(NAS)).toEqual([]);
  });

  it("asks for the plan of the same repository, and from then on for all of it in one question", async () => {
    tell(NAS);
    news(NAS, 7);
    await only(NAS).answer(there(7));
    expect(only(NAS).params).toEqual({ project: "far-one" });
    await only(NAS).answer(there(7, { plan: plan("p", []) }));
    expect(far().computers[NAS.ref]?.plans["far-one"]?.id).toBe("p");
    news(NAS, 8);
    expect(only(NAS).params).toEqual({ project: "far-one", after: 7 });
    await only(NAS).answer({ seq: 8, calls: [call("c", { project: "far-one" })] });
    expect(far().computers[NAS.ref]).toMatchObject({ seq: 8, calls: [{ id: "c" }] });
    expect(far().computers[NAS.ref]?.plans["far-one"]?.id).toBe("p");
    expect(openTo(NAS)).toEqual([]);
  });

  it("asks nothing for news that the last answer had already", async () => {
    tell(NAS);
    await read(NAS, there(5));
    news(NAS, 6);
    await only(NAS).answer({ seq: 9 });
    news(NAS, 8);
    news(NAS, 9);
    expect(openTo(NAS)).toEqual([]);
  });

  it("asks once more for all that came during a question", async () => {
    tell(NAS);
    await read(NAS, there(5));
    for (const seq of [6, 7, 8]) news(NAS, seq);
    expect(paramsTo(NAS)).toEqual([{ project: "far-one", after: 5 }]);
    await only(NAS).answer({ seq: 6 });
    expect(paramsTo(NAS)).toEqual([{ project: "far-one", after: 6 }]);
    await only(NAS).answer({ seq: 8 });
    expect(openTo(NAS)).toEqual([]);
  });

  it("does not ask again and again when an answer has a smaller number than its news", async () => {
    tell(NAS);
    await read(NAS, there(5));
    news(NAS, 9);
    await only(NAS).answer({ seq: 6 });
    expect(openTo(NAS)).toEqual([]);
    news(NAS, 10);
    expect(only(NAS).params).toEqual({ project: "far-one", after: 6 });
  });

  it("does not wait for another computer", async () => {
    tell(NAS, STUDIO);
    news(NAS, 7);
    news(STUDIO, 3);
    await only(STUDIO).answer(state(3, { projects: [] }));
    expect(Object.keys(far().computers)).toEqual([STUDIO.ref]);
    expect(openTo(NAS)).toHaveLength(1);
  });

  it("takes no answer from before the connection was lost", async () => {
    tell(NAS);
    news(NAS, 7);
    const lost = only(NAS);
    tell({ ...NAS, state: "away" });
    tell(NAS);
    news(NAS, 9);
    const next = openTo(NAS).find((asked) => asked !== lost);
    await next?.answer(state(9, { projects: [project("new")] }));
    await lost.answer(state(7, { projects: [project("old")] }));
    expect(far().computers[NAS.ref]).toMatchObject({ seq: 9, projects: [{ id: "new" }] });
  });

  it("is whole again after a gap, also when the number is the same", async () => {
    tell(NAS);
    await read(NAS, there(7, { calls: [call("c", { project: "far-one" })] }));
    tell({ ...NAS, state: "away" });
    tell(NAS);
    expect(openTo(NAS)).toEqual([]);
    news(NAS, 7);
    // Its projects are known by now, so the plan comes with the first question.
    expect(only(NAS).params).toEqual({ project: "far-one" });
    await only(NAS).answer(there(7));
    expect(far().calls).toEqual([]);
    expect(openTo(NAS)).toEqual([]);
  });

  it("is whole again when the number fell, because that is another journal", async () => {
    tell(NAS);
    await read(NAS, there(70));
    news(NAS, 3);
    expect(only(NAS).params).toEqual({ project: "far-one" });
  });

  it("keeps what it read of a computer that is away, with the time of that", async () => {
    tell(NAS);
    await read(NAS, there(7, { calls: [call("c", { project: "far-one" })] }));
    const [connected] = far().calls;
    expect(connected?.place).toEqual({
      ...{ computer: NAS.ref, name: "nas", project: "far-one", away: null },
    });
    vi.setSystemTime(NOW + 5 * MINUTE);
    tell({ ...NAS, state: "away" });
    expect(far().calls).toMatchObject([{ call: { id: "c" }, place: { away: NOW } }]);
    news(NAS, 8);
    expect(openTo(NAS)).toEqual([]);
  });

  it.each([
    ["removed", () => tell()],
    ["refused", () => tell({ ...NAS, state: "refused" })],
  ])("has nothing of a computer that is %s", async (_how, change) => {
    tell(NAS);
    await read(NAS, there(7, { calls: [call("c", { project: "far-one" })], plan: plan("p", []) }));
    news(NAS, 8);
    const late = only(NAS);
    change();
    expect(far()).toMatchObject({ computers: {}, calls: [], planPlace: null });
    await late.answer(there(8));
    expect(far().computers).toEqual({});
  });

  it("leaves what was read when a question fails, and the next news ask it again", async () => {
    tell(NAS);
    await read(NAS, there(7, { calls: [call("c", { project: "far-one" })] }));
    news(NAS, 8);
    await only(NAS).refuse("internal", "It failed.");
    expect(far().calls).toHaveLength(1);
    expect(far().computers[NAS.ref]).toMatchObject({ seq: 7, at: NOW });
    expect(openTo(NAS)).toEqual([]);
    news(NAS, 8);
    expect(only(NAS).params).toEqual({ project: "far-one", after: 7 });
  });

  it("tries again at once when news came while the first question failed", async () => {
    tell(NAS);
    news(NAS, 7);
    news(NAS, 8);
    await only(NAS).refuse("internal", "It failed.");
    expect(only(NAS).params).toEqual({});
    await only(NAS).refuse("internal", "It failed again.");
    expect(openTo(NAS)).toEqual([]);
  });

  it("asks nobody by the clock", async () => {
    tell(NAS);
    await read(NAS, there(7));
    const before = bridge.asked.length;
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(bridge.asked).toHaveLength(before);
  });
});

describe("the projects there", () => {
  const two = [project("one", { repo: REPO }), project("two", { repo: OTHER, called: 2 })];

  it("are the project on screen when they are the same repository, and none without one", async () => {
    await here({ projects: [project("one", { repo: null })] });
    tell(NAS);
    const calls = [call("c", { project: "plain" }), call("d", { project: "older" })];
    await read(
      NAS,
      state(7, { projects: [project("plain", { repo: null }), project("older")], calls }),
    );
    expect(callsHere()).toEqual([]);
    expect(ofProject(far().calls, null)).toEqual([]);
    expect(far().calls.map(({ project }) => project)).toEqual([null, null]);
  });

  it("are never one for having no repository", async () => {
    await here({ projects: [project("one", { repo: null })] });
    tell(NAS);
    news(NAS, 7);
    const projects = [project("plain", { repo: null }), project("older")];
    await only(NAS).answer(state(7, { projects, calls: [call("c", { project: "plain" })] }));
    expect(openTo(NAS), "nobody asks for their plan").toEqual([]);
    void readPlan(placeAt(NAS.ref, "plain"));
    await only(NAS).answer(plan("theirs", []));
    expect([currentPlan(), far().planPlace]).toEqual([null, null]);
    expect(far().projects.map((one) => one.here)).toEqual([null, null]);
  });

  it("belong to the folder here that is on screen, else to the one that called last", async () => {
    const folder = (id: string, called: number) => project(id, { repo: REPO, called });
    await here({ projects: [folder("one", 1), folder("two", 5), folder("three", 9)] });
    tell(NAS);
    await read(NAS, there(7));
    const half = () => far().projects.map((one) => one.here);
    expect(half()).toEqual(["one"]);
    useView.getState().showProject("two");
    expect(half()).toEqual(["two"]);
    useView.getState().showProject("elsewhere");
    expect(half()).toEqual(["three"]);
  });

  it("each have a question for their plan when two of them are one repository", async () => {
    await here();
    tell(NAS);
    news(NAS, 7);
    const clones = [project("a", { repo: REPO }), project("b", { repo: REPO })];
    const calls = [call("in-a", { project: "a" }), call("in-b", { project: "b" })];
    await only(NAS).answer(state(7, { projects: clones, calls }));
    for (const id of ["a", "b"]) {
      expect(only(NAS).params).toEqual({ project: id });
      await only(NAS).answer(state(7, { projects: clones, calls, plan: plan(`of-${id}`, []) }));
    }
    expect(callsHere().map((one) => [one.call.id, one.place.project])).toEqual([
      ["in-a", "a"],
      ["in-b", "b"],
    ]);
    news(NAS, 8);
    await only(NAS).answer({ seq: 8 });
    expect(only(NAS).params).toEqual({ project: "b", after: 7 });
    await only(NAS).answer({ seq: 8 });
    expect(openTo(NAS)).toEqual([]);
  });

  it("are others when another project comes on screen, and nothing is asked twice", async () => {
    await here({ projects: two });
    tell(NAS);
    const projects = [project("far-one", { repo: REPO }), project("far-two", { repo: OTHER })];
    const calls = [call("c", { project: "far-one" }), call("d", { project: "far-two" })];
    await read(NAS, state(7, { projects, calls, plan: plan("first", []) }));
    expect(callsHere().map((one) => one.call.id)).toEqual(["c"]);

    useView.getState().showProject("two");
    expect(callsHere().map((one) => one.call.id)).toEqual(["d"]);
    expect(only(NAS).params).toEqual({ project: "far-two" });
    await only(NAS).answer(state(7, { projects, calls, plan: plan("second", []) }));

    useView.getState().showProject("one");
    expect(openTo(NAS)).toEqual([]);
    expect(far().computers[NAS.ref]?.plans["far-one"]?.id).toBe("first");
    useView.getState().showProject("two");
    news(NAS, 8);
    await only(NAS).answer({ seq: 8 });
    useView.getState().showProject("one");
    expect(only(NAS).params).toEqual({ project: "far-one", after: 7 });
  });

  it("are asked for once the repository of the project here is known", async () => {
    await here({ projects: [project("one", { repo: null })] });
    tell(NAS);
    news(NAS, 7);
    await only(NAS).answer(there(7));
    expect(openTo(NAS)).toEqual([]);
    bridge.send({ type: "news", seq: 6 });
    const own = bridge.open().find((asked) => asked.computer === null);
    await own?.answer({ seq: 6, projects: [project("one", { repo: REPO })] });
    expect(only(NAS).params).toEqual({ project: "far-one" });
  });
});

describe("the lists", () => {
  it("have every request of a paired computer, also of a project that is not here", async () => {
    await here({
      projects: [
        project("one", { repo: REPO }),
        project("two", { repo: OTHER, called: 2 }),
        project("clone", { repo: OTHER, called: 9 }),
      ],
      requests: [request("own", { at: 1 })],
    });
    tell(NAS, STUDIO);
    const projects = [
      project("far-one", { repo: REPO }),
      project("far-two", { repo: OTHER }),
      project("strange", { repo: "c".repeat(40), name: "notes", above: "work" }),
      project("plain", { repo: null, name: "plain" }),
    ];
    const requests = [
      request("late", { at: 9, project: "far-one" }),
      request("ended", { at: 2, project: "far-one", state: "ended" }),
      request("else", { at: 5, project: "far-two" }),
      request("only there", { at: 1, project: "strange" }),
      request("no repository", { at: 4, project: "plain" }),
      // The person took this project off the list there. Its conversation waits all the same.
      request("not listed", { at: 6, project: "hidden" }),
    ];
    await read(NAS, state(7, { projects, requests }));
    await read(STUDIO, there(3, { requests: [request("early", { at: 3, project: "far-one" })] }));
    expect(far().open.map((one) => [one.request.id, one.place.name, one.project])).toEqual([
      ["only there", "nas", null],
      ["early", "studio", "one"],
      ["no repository", "nas", null],
      // Two folders here are this repository: it belongs to the one that called last.
      ["else", "nas", "clone"],
      ["not listed", "nas", null],
      ["late", "nas", "one"],
    ]);
    const named = new Map(far().open.map((one) => [one.request.id, one.there]));
    expect(named.get("only there")).toEqual({ name: "notes", above: "work" });
    expect(named.get("not listed")).toBeNull();
    expect(far().requests).toHaveLength(7);
    expect(ofProject(far().requests, "one").map((one) => one.request.id)).toEqual([
      ...["late", "ended", "early"],
    ]);
    // The lists of the window have them all behind its own, by their keys.
    expect(useData.getState().requests.map(({ id, project }) => [id, project])).toEqual([
      ["own", "one"],
      ...far().requests.map((one) => [one.key, one.project ?? `${one.request.project}@${NAS.ref}`]),
    ]);
  });

  it("have each project of a paired computer with its place and the one here it is", async () => {
    await here();
    tell(NAS);
    const projects = [
      project("far-one", { repo: REPO }),
      project("far-two", { repo: OTHER }),
      project("plain", { repo: null }),
    ];
    const calls = [call("c", { project: "far-one" }), call("d", { project: "far-two" })];
    const heard = vi.fn();
    const stop = useFar.subscribe(heard);
    await read(NAS, state(7, { projects, calls }));
    stop();
    expect(heard).toHaveBeenCalled();
    expect(far().projects.map((one) => [one.project, one.place, one.here])).toEqual(
      projects.map((one, i) => [one, placeAt(NAS.ref, one.id), i === 0 ? "one" : null]),
    );
    expect(far().calls.map((one) => [one.call, one.project])).toEqual([
      [calls[0], "one"],
      [calls[1], null],
    ]);
    // A project that comes to the list here has its other half at once.
    bridge.send({ type: "news", seq: 6 });
    const more = [project("one", { repo: REPO }), project("two", { repo: OTHER })];
    await bridge.open()[0]!.answer({ seq: 6, projects: more });
    expect(far().projects.map((one) => one.here)).toEqual(["one", "two", null]);
    expect(far().calls.map((one) => one.project)).toEqual(["one", "two"]);
  });

  it("keep the objects of what did not change", async () => {
    await here();
    tell(NAS);
    const calls = [call("a", { project: "far-one" }), call("b", { project: "far-one" })];
    await read(NAS, there(7, { calls }));
    const before = far();
    vi.setSystemTime(NOW + MINUTE);
    news(NAS, 8);
    await only(NAS).answer({ seq: 8, requests: [request("r", { project: "far-one" })] });
    expect(far().calls).toBe(before.calls);
    news(NAS, 9);
    const changed = [call("new", { project: "far-one" }), calls[0]!, { ...calls[1]!, title: "B" }];
    await only(NAS).answer({ seq: 9, calls: structuredClone(changed) });
    expect(far().calls[1]).toBe(before.calls[0]);
    expect(far().calls[2]).not.toBe(before.calls[1]);
  });
});

describe("the keys", () => {
  const place = (one: Computer, change: Partial<Place> = {}): Place => ({
    ...{ computer: one.ref, name: one.name, project: "far-one", away: null },
    ...change,
  });

  it("tell apart what has one ID on both computers", async () => {
    await here({ calls: [call("codex/1")], requests: [request("r")] });
    tell(NAS, STUDIO);
    const same = {
      projects: [project("one", { repo: REPO })],
      calls: [call("codex/1")],
      requests: [request("r")],
    };
    await read(NAS, state(5, same));
    await read(STUDIO, state(5, same));
    expect(far().calls.map(({ key }) => key)).toEqual([
      `codex/1@${NAS.ref}`,
      `codex/1@${STUDIO.ref}`,
    ]);
    expect(keyOf(null, "codex/1")).toBe("codex/1");
    const numbers = [null, ...far().calls.map((one) => one.place)].map((one) => keyOf(one, 12));
    expect(new Set(numbers).size).toBe(3);
    expect(numbers[0]).toBe(12);
    // Clear of every ID of a host and of a time in milliseconds, and still exact.
    for (const key of numbers.slice(1)) {
      expect(key).toBeGreaterThanOrEqual(2 ** 44);
      expect(key).toBeLessThan(2 ** 53);
    }
    // In the lists of the window they stand behind what this computer has.
    expect(useData.getState().calls.map(({ id }) => id)).toEqual([
      "codex/1",
      `codex/1@${NAS.ref}`,
      `codex/1@${STUDIO.ref}`,
    ]);
  });

  it("lead back to the place and to the ID of its host", async () => {
    await here();
    tell(NAS);
    const projects = [project("far-one", { repo: REPO }), project("far-two", { repo: OTHER })];
    const calls = [call("codex/1", { project: "far-two" })];
    const requests = [request("r", { project: "far-two" })];
    await read(NAS, state(5, { projects, calls, requests }));
    const two = place(NAS, { project: "far-two" });
    for (const id of ["codex/1", "r", "far-two"])
      expect(ofKey(keyOf(two, id))).toEqual({ place: two, id });
    // What is in none of the lists belongs to the project on screen.
    expect(ofKey(keyOf(place(NAS), "step"))).toEqual({ place: place(NAS), id: "step" });
    for (const at of [place(NAS), two])
      for (const id of [0, 1, 4_000_000_000])
        expect(ofKey(keyOf(at, id))).toEqual({ place: at, id });
    for (const id of ["codex/1", "a@b", "x@h-12"]) expect(ofKey(id)).toEqual({ place: null, id });
    for (const id of [0, 7, -1, NOW]) expect(ofKey(id)).toEqual({ place: null, id });
  });

  it("stay as they are when the computer goes away, comes back or is removed", async () => {
    await here();
    tell(NAS, STUDIO);
    await read(STUDIO, there(5));
    await read(NAS, there(5));
    const key = keyOf(place(NAS), 12);
    tell({ ...NAS, state: "away" }, STUDIO);
    expect(ofKey(key)).toEqual({ place: place(NAS, { away: NOW }), id: 12 });
    tell(NAS, STUDIO);
    expect(ofKey(key)).toEqual({ place: place(NAS), id: 12 });
    expect(keyOf(place(NAS), 12)).toBe(key);
    // It never leads to the host here instead.
    tell(STUDIO);
    expect(ofKey(key).place).toMatchObject({ computer: NAS.ref, name: "nas", away: NOW });
    expect(ofKey(keyOf(place(NAS), "r")).place).toMatchObject({ computer: NAS.ref, away: NOW });
  });

  it("bring the name that a plan gives a conversation to the one it has here", () => {
    tell(NAS);
    expect(callKey(place(NAS), "codex/1")).toBe(`codex/1@${NAS.ref}`);
    expect(callKey(place(NAS), `codex/1@${SELF.computer}`)).toBe("codex/1");
    expect(callKey(place(NAS), `codex/1@${STUDIO.ref}`)).toBe(`codex/1@${STUDIO.ref}`);
    expect(callKey(null, "codex/1")).toBe("codex/1");
    expect(callKey(null, `codex/1@${NAS.ref}`)).toBe(`codex/1@${NAS.ref}`);
  });

  it("lead a question to the host of the place", async () => {
    void askAt(place(NAS), "plan.list", { workspace: "far-one" });
    void askAt(null, "plan.list", { workspace: "one" });
    expect(bridge.asked.map(({ computer, params }) => [computer, params])).toEqual([
      [NAS.ref, { workspace: "far-one" }],
      [null, { workspace: "one" }],
    ]);
  });
});

describe("the plan on screen", () => {
  const mine = plan("mine", []);
  const theirs = plan("theirs", []);
  /** The ID of a plan there is a key here, so that a question about it goes to its host. */
  const THEIRS = `theirs@${NAS.ref}`;
  const both = async (own: Plan | null, other: Plan | null) => {
    await here({ plan: own });
    tell(NAS);
    await read(NAS, there(7, { plan: other }));
  };
  const shown = () => [currentPlan()?.id ?? null, far().planPlace?.name ?? null];

  it.each<[string, Plan | null, Plan | null, [string | null, string | null]]>([
    ["here alone", mine, null, ["mine", null]],
    ["there alone", null, theirs, [THEIRS, "nas"]],
    ["on both", mine, theirs, ["mine", null]],
    ["on both, and the one here is done", { ...mine, state: "done" }, theirs, ["mine", null]],
    ["on neither", null, null, [null, null]],
    ["replaced here", { ...mine, state: "replaced" }, theirs, [THEIRS, "nas"]],
    ["replaced there", null, { ...theirs, state: "replaced" }, [null, null]],
    ["a list here and a plan there", { ...mine, from: "todo" }, theirs, [THEIRS, "nas"]],
    ["a list on both", { ...mine, from: "todo" }, { ...theirs, from: "todo" }, ["mine", null]],
    ["a list there alone", null, { ...theirs, from: "todo" }, [THEIRS, "nas"]],
  ])("is the one that counts: %s", async (_name, own, other, expected) => {
    await both(own, other);
    expect(shown()).toEqual(expected);
  });

  it("is not known before the host here was asked, and is none of another repository", async () => {
    bridge.send({ type: "settings", settings: settings({ project: "one" }) });
    expect(currentPlan()).toBeUndefined();
    await here();
    tell(NAS);
    const projects = [project("far-one", { repo: OTHER })];
    await read(NAS, state(7, { projects, plan: theirs }));
    expect(shown()).toEqual([null, null]);
  });

  it("is told to those who listen to `useData`, which has nothing of it", async () => {
    await here();
    tell(NAS);
    const heard: (string | null)[] = [];
    const before = useData.getState();
    const stop = useData.subscribe((data) => void heard.push(currentPlan(data)?.id ?? null));
    await read(NAS, there(7, { plan: theirs }));
    expect(heard).toEqual([THEIRS]);
    expect(useData.getState()).toEqual(before);
    news(NAS, 8);
    await only(NAS).answer({ seq: 8, calls: [call("c")] });
    expect(heard, "nothing of the plan changed").toHaveLength(1);
    tell();
    expect(heard).toEqual([THEIRS, null]);
    stop();
  });

  it("stays while its computer is away, and its place says so", async () => {
    await both(null, theirs);
    tell({ ...NAS, state: "away" });
    expect(currentPlan()?.id).toBe(THEIRS);
    expect(far().planPlace).toMatchObject({ name: "nas", away: NOW });
  });

  it("is the one here as soon as that counts, and the one there once it gave way", async () => {
    await both(null, theirs);
    for (const [seq, own, expected] of [
      [8, mine, ["mine", null]],
      [9, null, [THEIRS, "nas"]],
    ] as const) {
      bridge.send({ type: "news", seq });
      await bridge.open()[0]!.answer({ seq, plan: own });
      expect(shown()).toEqual(expected);
    }
  });

  it("goes with the project on screen", async () => {
    await here({ projects: [project("one", { repo: REPO }), project("two", { repo: OTHER })] });
    tell(NAS);
    await read(NAS, there(7, { plan: theirs }));
    useView.getState().showProject("two");
    expect(currentPlan()).toBeUndefined();
    expect(far().planPlace).toBeNull();
  });

  it("is the one in work and then the newer one, whatever was reported last", async () => {
    await here();
    tell(NAS, STUDIO);
    const old = plan("old", [], { created: 1, updated: 99 });
    await read(NAS, there(7, { plan: old }));
    await read(STUDIO, there(7, { plan: plan("new", [], { created: 5, updated: 6 }) }));
    expect(shown()).toEqual([`new@${STUDIO.ref}`, "studio"]);
    news(STUDIO, 8);
    await only(STUDIO).answer({ seq: 8, plan: plan("new", [], { created: 5, state: "done" }) });
    expect(shown()).toEqual([`old@${NAS.ref}`, "nas"]);
  });

  it("names the conversations by their keys here", async () => {
    const at = 1;
    const told = plan("theirs", [
      step("a", {
        owners: ["codex/there", `codex/here@${SELF.computer}`, `codex/third@${STUDIO.ref}`],
        by: { kind: "claim", conversation: "codex/there", at },
        reason: { kind: "added", text: "", at, conversation: `codex/here@${SELF.computer}` },
      }),
      step("b"),
    ]);
    await both(null, told);
    const [a, b] = currentPlan()!.steps;
    expect(a?.owners).toEqual([
      `codex/there@${NAS.ref}`,
      "codex/here",
      `codex/third@${STUDIO.ref}`,
    ]);
    expect([a?.by.conversation, a?.reason?.conversation]).toEqual([
      `codex/there@${NAS.ref}`,
      "codex/here",
    ]);
    expect(currentPlan(), "the same answer is the same object").toBe(currentPlan());
    news(NAS, 8);
    const next = structuredClone(told);
    next.steps[0]!.state = "doing";
    await only(NAS).answer({ seq: 8, plan: next });
    expect(currentPlan()?.steps[0]?.state).toBe("doing");
    expect(currentPlan()?.steps[1]).toBe(b);
  });

  it("names them anew once the name of this computer is known", async () => {
    await here();
    bridge.send({ type: "computers", computers: [NAS], offer: null, self: null });
    const told = plan("theirs", [step("a", { owners: [`codex/here@${SELF.computer}`] })]);
    await read(NAS, there(7, { plan: told }));
    const heard = vi.fn();
    const stop = useData.subscribe(heard);
    tell(NAS);
    expect(currentPlan()?.steps[0]?.owners).toEqual(["codex/here"]);
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe("the plan of a project that is not on screen", () => {
  it("is asked of its host and kept with what was read of the computer", async () => {
    await here();
    tell(NAS);
    await read(NAS, state(7, { projects: [project("far-two", { repo: OTHER })] }));
    const place: Place = { computer: NAS.ref, name: "nas", project: "far-two", away: null };
    const done = readPlan(place);
    expect(only(NAS)).toMatchObject({ method: "plan.show", params: { workspace: "far-two" } });
    const gone = plan("p", [], { state: "replaced" });
    await only(NAS).answer(gone);
    expect(await done).toBe(true);
    expect(far().computers[NAS.ref]?.plans["far-two"]).toEqual(gone);

    const failed = readPlan(place);
    await only(NAS).refuse("away", "nas is not connected.");
    expect(await failed).toBe(false);
    expect(far().computers[NAS.ref]?.plans["far-two"]).toEqual(gone);
    void readPlan(place);
    const late = only(NAS);
    tell();
    await late.answer(gone);
    expect(far().computers).toEqual({});
  });
});
