// @vitest-environment jsdom
// The sets of changes of a paired computer (docs/canvas-timeline.md section 15.3): what its host is asked,
// how its sets stand among those here, what they are called, and that an undo goes there.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEvent, ChangeSet } from "../../../shared/app.ts";
import type { RevertPreview, RevertTarget } from "../../../shared/changes.ts";
import type { Computer } from "../../../shared/bridge.ts";
import { setLanguage } from "../../l10n/index.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import { build, dayStart } from "../../pro/timeline/calc/index.ts";
import { startData, useData } from "../../state/data.ts";
import { PRESS_MS, useDecisions } from "../../state/decide.ts";
import { listen } from "../../state/events.ts";
import { keyOf, useFar } from "../../state/far.ts";
import { forgetLoaded } from "../../state/loaded.ts";
import { useShell } from "../../state/shell.ts";
import * as made from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import { useTimeline } from "../state.ts";
import { callOf, useDay } from "./data.ts";
import { useRevert } from "./revert.ts";
import { nameOf, type DaySet } from "./sets.ts";
import { callThere, setName, useWordsThere } from "./there.ts";

const NOW = new Date(2026, 11, 29, 14, 31).getTime();
const since = dayStart(NOW);
const NAS = made.computer("nas", 1);
const REPO = "a".repeat(40);
const minutes = (n: number) => NOW - n * 60_000;

const set = (task: string, at: number, change: Partial<ChangeSet> = {}): ChangeSet => ({
  ...{ task, at, run: null, agents: ["codex"], reverted: false },
  files: [{ path: `src/${task}.ts`, status: "modified", added: 1, removed: 0 }],
  ...change,
});
const event = (id: number, at: number, change: Partial<AppEvent> = {}): AppEvent => ({
  ...{ id, at, until: at, call: "codex/2", actor: "codex", subagent: null, kind: "edit" },
  ...{ ok: null, text: { code: "", args: {}, text: "" }, files: [], created: [], deleted: [] },
  ...{ lines: null, tests: null, step: null, prompt: null },
  ...change,
});

let bridge: made.FakeBridge;
let stops: (() => void)[] = [];
let clock = 0;
/** What the main process says of the computer. */
const tell = (state: Computer["state"]) =>
  act(async () => {
    const self = { computer: "h-00000000000000ff", name: "laptop" };
    bridge.send({ type: "computers", computers: [{ ...NAS, state }], offer: null, self });
    await made.settle();
  });
/** Its host has news, and is read. */
const news = (seq: number) =>
  act(async () => {
    bridge.send({ type: "farNews", computer: NAS.ref, seq });
    const theirs = made.state(seq, {
      projects: [made.project("far-one", { repo: REPO })],
      calls: [made.call("codex/2", { project: "far-one", session: 3, title: "Read the file" })],
    });
    for (let asked; (asked = waiting("app.state")[0]);) await asked.answer(theirs);
  });
const waiting = (method: string) => bridge.open().filter((one) => one.method === method);
const asked = (method: string, isThere = true) =>
  bridge.asked.filter((one) => one.method === method && (one.computer !== null) === isThere);
/** Answers every open question of a method, by the computer that was asked. */
const answer = (method: string, there: unknown, here?: unknown) =>
  act(async () => {
    for (const one of waiting(method)) await one.answer(one.computer === null ? here : there);
  });

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW });
  vi.advanceTimersByTime((clock += PRESS_MS * 2));
  vi.setSystemTime(NOW);
  setLanguage("en");
  forgetLoaded();
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  useDecisions.setState({}, true);
  useTimeline.setState({ at: null, change: null });
  bridge = made.fakeBridge();
  window.lemonade = bridge;
  stops = [startData(), listen()];
  bridge.send({ type: "settings", settings: made.settings({ project: "one" }) });
  bridge.host("ready");
  const own = { projects: [made.project("one", { repo: REPO })], calls: [made.call("codex/1")] };
  await bridge.open()[0]!.answer(made.state(5, own));
  await tell("connected");
  await news(7);
  const { calls } = useData.getState();
  const model = build([], null, calls);
  useRecorded.setState({ project: "one", state: "ready", problem: null, model, changed: 0 });
});
afterEach(() => {
  cleanup();
  stops.forEach((stop) => stop());
  vi.useRealTimers();
});

const HERE = { sets: [set("own", minutes(10), { agents: [] }), set("call:codex/1", minutes(30))] };
const THERE = { sets: [set("prompt:4", minutes(5)), set("call:codex/2", minutes(20))] };
/** The sets of the day, with those of both computers. */
async function theDay() {
  const day = renderHook(() => useDay());
  await answer("app.changes", { ...THERE, files: [] }, { ...HERE, files: [] });
  const sets = () => day.result.current.told?.sets ?? [];
  return { ...day, sets, tasks: () => sets().map(({ task }) => task) };
}

describe("the sets of the day", () => {
  it("have those of the paired computer among them, for the same span of time", async () => {
    const { sets, tasks } = await theDay();
    expect(asked("app.changes").map((one) => [one.computer, one.params])).toEqual([
      [NAS.ref, { project: "far-one", since }],
    ]);
    expect(asked("app.changes", false).map((one) => one.params)).toEqual([
      { project: "one", since },
    ]);
    expect(tasks()).toEqual(["call:codex/1", "call:codex/2", "own", "prompt:4"]);
    expect(sets().map(({ far }) => far?.place.name)).toEqual([undefined, "nas", undefined, "nas"]);
  });

  it("are asked for again at the news of that computer alone", async () => {
    const { tasks } = await theDay();
    await news(8);
    expect(asked("app.changes")).toHaveLength(2);
    expect(asked("app.changes", false)).toHaveLength(1);
    // What is known stays until the answer is there.
    expect(tasks()).toHaveLength(4);
    await answer("app.changes", { sets: [], files: [] });
    expect(tasks()).toEqual(["call:codex/1", "own"]);
  });

  it("stay while that computer is away, with the time they were read", async () => {
    const { sets, tasks, result } = await theDay();
    await tell("away");
    expect(tasks()).toHaveLength(4);
    expect(sets()[1]?.far?.place.away).toBe(useFar.getState().computers[NAS.ref]!.at);
    expect(sets()[0]).toMatchObject({ task: "call:codex/1" });
    expect(result.current.missing).toEqual([]);
  });

  it("say which folder could not be read, and have the others", async () => {
    const { result } = renderHook(() => useDay());
    await answer("app.changes", { sets: [], files: [] }, { ...HERE, files: [] });
    await news(8);
    expect(result.current.missing).toEqual([]);
    cleanup();
    forgetLoaded();
    const again = renderHook(() => useDay());
    await act(async () => {
      for (const one of waiting("app.changes"))
        if (one.computer === null) await one.answer({ ...HERE, files: [] });
        else await one.refuse("away", "nas is not connected now.");
    });
    const { told, missing } = again.result.current;
    expect(told?.sets).toHaveLength(2);
    expect(missing.map(({ folder, problem }) => [folder.key, problem.kind])).toEqual([
      [`far-one@${NAS.ref}`, "away"],
    ]);
    // It is asked for once more when the computer is back.
    const before = asked("app.changes").length;
    await tell("away");
    await tell("connected");
    expect(asked("app.changes")).toHaveLength(before + 1);
  });

  it("are those up to the last change there at an earlier moment", async () => {
    const at = minutes(8);
    useTimeline.setState({ at });
    const events = [event(1, minutes(20)), event(2, minutes(5)), event(3, minutes(9))];
    const { result, rerender } = renderHook(() => useDay());
    expect(asked("app.events").map(({ params }) => params)).toEqual([
      {
        ...{ project: "far-one", limit: 1000 },
        kinds: ["edit", "merge", "undo", "commit", "check"],
      },
    ]);
    expect(asked("app.changes")).toHaveLength(0);
    // A check there changed nothing.
    const [first, last, check] = events;
    const told = [first, { ...check!, kind: "check" }, last];
    await answer("app.events", { seq: 7, events: told, more: false });
    expect(asked("app.changes").map(({ params }) => params)).toEqual([
      { project: "far-one", since, until: minutes(20) },
    ]);
    await answer("app.changes", { sets: [set("call:codex/2", minutes(20))], files: [] });
    expect(result.current.told?.sets[0]?.far?.until).toBe(minutes(20));
    // The line goes on over no change: nothing is asked. Before the first one there is no set.
    act(() => useTimeline.setState({ at: minutes(7) }));
    rerender();
    expect(asked("app.changes")).toHaveLength(1);
    act(() => useTimeline.setState({ at: minutes(25) }));
    expect(asked("app.changes")).toHaveLength(1);
    expect(result.current.told?.sets).toEqual([]);
  });
});

describe("the name of a set there", () => {
  const far = () => {
    const [one] = useFar.getState().projects;
    return { key: one!.key, place: one!.place, until: null };
  };
  const there = (task: string): DaySet => ({ ...set(task, 1), far: far() });
  const none = new Map<string, string>();

  it("is that of its instruction, which its host is asked for", async () => {
    const model = useRecorded.getState().model;
    const one = there("prompt:4");
    const { result } = renderHook(() =>
      useWordsThere([one, there("prompt:9"), set("prompt:4", 1)]),
    );
    expect(asked("app.words").map(({ params }) => params)).toEqual([
      { project: "far-one", events: [9, 4] },
    ]);
    expect(asked("app.words", false)).toHaveLength(0);
    await answer("app.words", { words: [{ event: 4, text: "Read the bank file.\nWith tests." }] });
    expect(setName(model, one, result.current)).toBe("Read the bank file");
    // An instruction here with the same number is another one.
    const own = build([event(9, 1, { kind: "prompt" })], null, []);
    expect(setName(own, there("prompt:9"), result.current)).toBe("Earlier work");
  });

  it("is that of its conversation there, and not of one here with the same ID", () => {
    const { calls } = useData.getState();
    const model = build([], null, [...calls, made.call("codex/2", { title: "Another one" })]);
    expect(setName(model, there("call:codex/2"), none)).toBe("Read the file");
    expect(callThere(model, there("call:codex/2"), null)?.title).toBe("Read the file");
    expect(callOf(model, set("call:codex/2", 1))?.title).toBe("Another one");
    // Of a step the last change there says whose work it was.
    const events = [event(1, 1, { step: "s1" }), event(2, 2, { step: "s2", call: "codex/9" })];
    expect(callThere(model, there("step:s1"), events)?.id).toBe(keyOf(far().place, "codex/2"));
    expect(callThere(model, there("step:s2"), events)).toBeNull();
  });

  it("tells it from the set here of the same step", () => {
    expect(nameOf(there("step:s1"))).not.toBe(nameOf(set("step:s1", 1)));
  });
});

describe("an undo there", () => {
  const target: RevertTarget = {
    ...{ kind: "files", scope: { task: "step:s1", since: 1 }, paths: ["a.ts"], tree: "" },
  };
  const text = { code: "", args: {}, text: "" };
  const preview: RevertPreview = {
    ...{ id: "p1", digest: "d1", target, title: text, ok: true, refusal: null, pause: null },
    ...{ also: [], ways: [] },
    files: [
      {
        ...{ path: "a.ts", tree: "", action: "restore", why: text, conflict: null },
        ...{ current: { sha256: "1", text: "b" }, result: { text: "a" } },
      },
    ],
  };
  const start = () =>
    renderHook(() => {
      const [folder] = useFar((state) => state.projects);
      return { there: useRevert(target, folder), here: useRevert(target) };
    });

  it("is previewed and applied by the host there, once, and leaves the one here", async () => {
    const { result } = start();
    await answer("revert.preview", preview, preview);
    expect(asked("revert.preview").map(({ params }) => params)).toEqual([
      { workspace: "far-one", target },
    ]);
    expect(result.current.there.ready).toBe(true);
    expect(asked("revert.apply")).toHaveLength(0);
    act(() => {
      void result.current.there.apply();
      void result.current.there.apply();
    });
    const [sent, ...more] = asked("revert.apply");
    expect(more).toEqual([]);
    expect(sent).toMatchObject({ computer: NAS.ref });
    expect(sent!.params).toMatchObject({ workspace: "far-one", preview: "p1", digest: "d1" });
    expect(result.current.there.busy).toBe(true);
    expect(result.current.here.busy).toBe(false);
    await act(() => sent!.answer({ revert: "r", files: ["a.ts"], session: 1, episode: 5 }));
    expect(asked("revert.apply", false)).toHaveLength(0);
  });

  it("cannot be pressed while the computer is away, and can be when it is back", async () => {
    const { result } = start();
    await answer("revert.preview", preview, preview);
    await tell("away");
    expect(result.current.there).toMatchObject({ ready: false, problem: null });
    expect(result.current.there.preview).toEqual(preview);
    expect(result.current.here.ready).toBe(true);
    await act(async () => expect(await result.current.there.apply()).toBeNull());
    expect(asked("revert.apply")).toHaveLength(0);
    await tell("connected");
    expect(result.current.there.ready).toBe(true);
  });
});
