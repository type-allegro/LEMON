// @vitest-environment jsdom
// What the hooks ask the host for, and when a component is drawn again (docs/canvas-timeline.md section
// 11): the canvas asks for the waits alone, and what did not change is the same object.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEvent, AppState } from "../../shared/app.ts";
import type { Plan } from "../../shared/plan.ts";
import { startRecorded } from "../pro/data/recorded.ts";
import { usePro } from "../pro/state.ts";
import { startData } from "../state/data.ts";
import { listen } from "../state/events.ts";
import { forgetLoaded } from "../state/loaded.ts";
import { useShell } from "../state/shell.ts";
import {
  computer,
  fakeBridge,
  project,
  settings,
  settle,
  state,
  type FakeBridge,
} from "../state/testing.ts";
import { useView } from "../state/view.ts";
import type { Clips } from "./clips.ts";
import type { Drift } from "./drift.ts";
import { A, asks, changed, did, made, madeCall, madeStep, min, told, waited } from "./testing.ts";
import type { Scene } from "./types.ts";
import {
  useClips,
  useDrift,
  useFileRows,
  usePastScene,
  useScene,
  useStepEvents,
  useWaits,
} from "./use.ts";

const steps = [
  did("a", 0, null, { minutes: 10 }),
  madeStep("b", {
    ...{ after: ["a"], minutes: 5 },
    reason: { kind: "added", text: "why", at: min(2), conversation: A },
  }),
];
const events = [made(1, "edit", min(1), { step: "a", files: ["x"] }), waited(2, "a", 3, null)];
const ADDED = [changed(1, "add", 2, "b", { before: 40, after: 30 })];
let changes = ADDED;
const shown = (more: Partial<Plan> = {}, change: Partial<AppState> = {}): Partial<AppState> => ({
  ...{ projects: [project("p")], calls: [madeCall(A, { state: "waiting" })] },
  ...{ requests: [asks("q", "a", 3)], plan: { ...told(steps).plan!, ...more }, ...change },
});

let bridge: FakeBridge;
let seq: number;
let now: Partial<AppState>;
let stops: (() => void)[] = [];

/** Answers all that is asked, and what is asked after that. */
async function answer(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i++) {
      await settle();
      for (const { method, params, answer: say } of bridge.open()) {
        const kinds = params["kinds"] as string[] | undefined;
        if (method === "app.state") await say(state(seq, now));
        else if (method === "plan.changes") await say({ changes });
        else
          await say({
            ...{ seq, more: false },
            events: events.filter(({ kind }) => !kinds || kinds.includes(kind)),
          });
      }
    }
  });
}
async function news(change: Partial<AppState>): Promise<void> {
  now = change;
  seq += 1;
  act(() => bridge.send({ type: "news", seq }));
  await answer();
}
const asked = (method: string) =>
  bridge.asked.filter((one) => one.method === method).map(({ params }) => params);

beforeEach(async () => {
  vi.useFakeTimers({ now: min(5) });
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  usePro.setState(usePro.getInitialState(), true);
  forgetLoaded();
  // What the test before this one read is forgotten.
  startRecorded()();
  bridge = fakeBridge();
  vi.stubGlobal("lemonade", bridge);
  seq = 5;
  changes = ADDED;
  now = shown();
  stops = [startData(), listen()];
  bridge.send({ type: "settings", settings: settings({ project: "p" }) });
  bridge.host("ready");
  await answer();
});
afterEach(() => {
  cleanup();
  stops.forEach((stop) => stop());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks for the waits alone where the canvas shows the scene", async () => {
  let scene: Scene | null = null;
  const Canvas = () => ((scene = useScene("waits")), null);
  render(<Canvas />);
  await answer();
  expect(asked("app.events")).toEqual([{ project: "p", kinds: ["wait"], limit: 1000 }]);
  expect(asked("plan.changes")).toEqual([{ plan: "plan" }]);
  expect(scene).toMatchObject({
    ...{ at: min(5), past: false, requests: [{ id: "q", number: 1, minutes: 2, blocks: ["b"] }] },
    steps: [{ look: "waiting" }, { look: "todo" }],
    changed: { percent: { before: 40, after: 30 } },
    end: { at: min(18) },
  });
});

it("asks for the changes where an undo set a step back, and again after the next one", async () => {
  let scene: Scene | null = null;
  const Canvas = () => ((scene = useScene("waits")), null);
  const back = (at: number) =>
    shown({
      steps: [steps[0]!, madeStep("b", { after: ["a"], undone: min(at) })],
      percent: {
        ...told(steps).plan!.percent,
        value: 30,
        was: { value: 40, reason: "", at: min(2) },
      },
    });
  now = shown({ steps: [steps[0]!, madeStep("b", { after: ["a"] })] });
  changes = [changed(1, "undo", 2, "b", { before: 40, after: 30 })];
  await news(now);
  render(<Canvas />);
  await answer();
  expect(asked("plan.changes")).toEqual([]);
  await news(back(2));
  expect(asked("plan.changes")).toHaveLength(1);
  expect(scene).toMatchObject({
    steps: [{ undone: null }, { look: "todo", undone: min(2) }],
    percent: { was: { value: 40 }, undone: 1 },
  });
  await news(back(2));
  expect(asked("plan.changes")).toHaveLength(1);
  await news(back(4));
  expect(asked("plan.changes")).toHaveLength(2);
});

it("asks for the waits again when a request came or went, not at each report", async () => {
  const Canvas = () => (useScene("waits"), null);
  render(<Canvas />);
  await answer();
  await news(shown({ seq: 2, updated: 9 }));
  expect(asked("app.events")).toHaveLength(1);
  await news(shown({ seq: 2, updated: 9 }, { requests: [] }));
  expect(asked("app.events")).toHaveLength(2);
  expect(asked("plan.changes")).toHaveLength(1);
});

it("draws a component again only when its part changed", async () => {
  const drawn = { steps: 0, minutes: 0 };
  const Steps = () => (useScene("waits", (scene) => scene?.steps), drawn.steps++, null);
  const Minutes = () => {
    useScene("waits", (scene) => scene?.requests.map(({ minutes }) => minutes));
    drawn.minutes++;
    return null;
  };
  render(
    <>
      <Steps />
      <Minutes />
    </>,
  );
  await answer();
  // The added step is not new any more.
  act(() => void vi.advanceTimersByTime(61_000));
  const before = { ...drawn };
  act(() => void vi.advanceTimersByTime(30_000));
  expect(drawn).toEqual(before);
  act(() => void vi.advanceTimersByTime(31_000));
  expect(drawn).toEqual({ steps: before.steps, minutes: before.minutes + 1 });
});

it("reads every event for the timeline, with the clips, the moves and an earlier moment", async () => {
  const seen: {
    scene: Scene | null;
    past: Scene | null;
    clips: Clips | null;
    drift: Drift | null;
  } = { scene: null, past: null, clips: null, drift: null };
  let files: string[] = [];
  const Timeline = () => {
    seen.scene = useScene("events");
    seen.past = usePastScene(min(2.5));
    seen.clips = useClips();
    seen.drift = useDrift();
    files = (useFileRows() ?? []).map(({ id }) => id);
    return null;
  };
  render(<Timeline />);
  await answer();
  expect(asked("app.events")[0]).toEqual({ project: "p", limit: 1000 });
  expect(seen.scene!.calls).toMatchObject([{ id: A, step: "a", does: "wait" }]);
  expect(seen.past).toMatchObject({ past: true, percent: { value: 30 }, requests: [] });
  expect(seen.clips!.done.map(({ kind, number }) => [kind, number])).toEqual([
    ["work", null],
    ["wait", 1],
  ]);
  expect(seen.drift!.moves.map(({ cause }) => cause)).toEqual(["plan", "waited"]);
  expect(files).toEqual(["x"]);
});

it("lists the events of one step, up to an earlier moment when one is looked at", async () => {
  let all: number[] = [];
  let early: number[] = [];
  let other: number[] = [];
  const Step = () => {
    all = useStepEvents("a").map(({ id }) => id);
    early = useStepEvents("a", min(2)).map(({ id }) => id);
    other = useStepEvents("b").map(({ id }) => id);
    return null;
  };
  render(<Step />);
  await answer();
  expect(all).toEqual([1, 2]);
  expect(early).toEqual([1]);
  expect(other).toEqual([]);
});

it("knows nothing before the host told of the project", () => {
  let scene: Scene | null | undefined;
  const Canvas = () => ((scene = useScene("waits")), null);
  act(() => useView.setState({ project: "other" }));
  render(<Canvas />);
  expect(scene).toBeNull();
});

describe("with a paired computer that has the repository", () => {
  const NAS = computer("nas", 1);
  const REPO = "a".repeat(40);
  const FAR = "codex/far";
  const KEY = `${FAR}@${NAS.ref}`;
  /** What the computer has, and what it is asked. */
  let there: Partial<AppState>;
  let waits: AppEvent[];
  let scene: Scene | null;
  let held: ReadonlyMap<string, readonly { from: number; to: number }[]>;

  const connect = (change: Partial<typeof NAS> = {}) =>
    act(() =>
      bridge.send({
        ...{ type: "computers", computers: [{ ...NAS, ...change }], offer: null },
        self: { computer: "h-00000000000000ff", name: "laptop" },
      }),
    );
  /** Answers both hosts until nothing is asked any more. */
  async function both(): Promise<void> {
    await act(async () => {
      for (let i = 0; i < 12; i++) {
        await settle();
        for (const { method, params, computer: ref, answer: say } of bridge.open()) {
          if (method === "app.state") await say(ref ? state(far, there) : state(seq, now));
          else if (method === "plan.changes") await say({ changes });
          else
            await say({
              ...{ seq: ref ? far : seq, more: false },
              events: (ref ? waits : events).filter(
                ({ kind }) => !(params["kinds"] as string[]) || kind === "wait",
              ),
            });
        }
      }
    });
  }
  let far: number;
  async function newsThere(change: Partial<AppState>): Promise<void> {
    there = { ...there, ...change };
    far += 1;
    act(() => bridge.send({ type: "farNews", computer: NAS.ref, seq: far }));
    await both();
  }
  const askedOf = (ref: string | null) =>
    bridge.asked
      .filter((one) => one.method === "app.events" && one.computer === ref)
      .map(({ params }) => params);
  const Canvas = () => {
    scene = useScene("waits");
    held = useWaits("p");
    return null;
  };

  beforeEach(async () => {
    far = 7;
    waits = [waited(2, "b", 1, 2, FAR), waited(9, "b", 4, null, FAR)];
    there = {
      projects: [project("far-one", { repo: REPO })],
      calls: [madeCall(FAR, { agent: "codex", project: "far-one", state: "waiting" })],
      requests: [asks("q", "b", 4, { project: "far-one", call: FAR, agent: "codex" })],
    };
    const doing = did("b", 0, null, { owners: [KEY] });
    now = shown({ steps: [steps[0]!, doing] }, { projects: [project("p", { repo: REPO })] });
    await news(now);
    connect();
    render(<Canvas />);
    act(() => bridge.send({ type: "farNews", computer: NAS.ref, seq: far }));
    await both();
  });

  it("asks it for its waits alone, by the project there, and has them with those of this one", () => {
    expect(askedOf(NAS.ref)).toEqual([{ project: "far-one", kinds: ["wait"], limit: 1000 }]);
    expect(askedOf(null)).toEqual([{ project: "p", kinds: ["wait"], limit: 1000 }]);
    expect(scene).toMatchObject({
      steps: [
        { look: "waiting", number: 1 },
        { look: "waiting", number: 2 },
      ],
      calls: [{ id: A }, { id: KEY, step: "b", place: { name: "nas", away: null } }],
    });
    expect(held.get("a")).toMatchObject([{ from: min(3), to: Infinity }]);
    expect(held.get("b")).toMatchObject([
      { from: min(1), to: min(2) },
      { from: min(4), to: Infinity },
    ]);
  });

  it("asks it again when a request there came or went, and never this computer for it", async () => {
    const plan = there.calls!.map((call) => ({ ...call, title: "another" }));
    await newsThere({ calls: plan });
    expect(askedOf(NAS.ref)).toHaveLength(1);
    waits = [waited(9, "b", 4, 5, FAR)];
    await newsThere({ requests: [] });
    expect(askedOf(NAS.ref).slice(1)).toEqual([
      { project: "far-one", kinds: ["wait"], after: 7, limit: 5000 },
    ]);
    expect(askedOf(null)).toHaveLength(1);
    expect(held.get("b")).toMatchObject([{ to: min(2) }, { from: min(4), to: min(5) }]);
  });

  it("keeps them while it is away, and reads them anew when it is back", async () => {
    const before = held;
    connect({ state: "away" });
    await both();
    expect(scene!.steps[1]).toMatchObject({ look: "waiting", place: { away: min(5) } });
    expect(held.get("b")).toEqual(before.get("b"));
    expect(askedOf(NAS.ref)).toHaveLength(1);
    waits = [waited(2, "b", 1, 2, FAR)];
    connect();
    await newsThere({ requests: [] });
    expect(askedOf(NAS.ref).slice(1)).toEqual([askedOf(NAS.ref)[0]]);
    expect(held.get("b")).toMatchObject([{ from: min(1), to: min(2) }]);
  });

  it("hears of the next request after its journal began anew", async () => {
    connect({ state: "away" });
    far = 1;
    waits = [waited(1, "b", 5, null, FAR)];
    connect();
    await newsThere({});
    expect(held.get("b")).toMatchObject([{ from: min(5), to: Infinity }]);
    waits = [waited(1, "b", 5, 6, FAR)];
    await newsThere({ requests: [] });
    expect(held.get("b")).toMatchObject([{ from: min(5), to: min(6) }]);
  });
});
