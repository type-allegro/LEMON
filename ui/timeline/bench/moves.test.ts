// The line of now goes between what happened (docs/design/canvas-timeline/SPEC.md 8.7), and only up to
// the last news while the host is away.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRecorded } from "../../pro/data/recorded.ts";
import { build } from "../../pro/timeline/calc/index.ts";
import { A, made, madeCall, madePlan, min } from "../../scene/testing.ts";
import { useData } from "../../state/data.ts";
import { useShell } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { useTimeline } from "../state.ts";
import {
  before,
  followed,
  next,
  play,
  showing,
  stop,
  stopsOf,
  toMoment,
  toNow,
  toStart,
} from "./moves.ts";

const plan = (op: string, id: number, at: number) =>
  made(id, "plan", min(at), { text: { code: `event.plan.${op}`, args: {}, text: op } });

const events = [
  plan("start", 1, 1),
  made(2, "read", min(2), { until: min(3) }),
  made(3, "edit", min(4), { until: min(5), files: ["a"], ok: true }),
  made(4, "edit", min(6), { until: min(7), files: ["a"], ok: false }),
  made(5, "check", min(8), { until: min(10), ok: false, tests: { passed: 1, total: 2 } }),
  made(6, "wait", min(12), { until: min(15) }),
  made(7, "message", min(16)),
  made(8, "decision", min(17)),
  plan("began", 9, 18),
  plan("drop", 10, 19),
  made(11, "edit", min(20), { until: null, files: ["b"] }),
  plan("undo", 12, 22),
];
const STOPS = [1, 5, 10, 12, 15, 17, 19, 22];
const at = () => {
  const { at: moment } = useTimeline.getState();
  return moment === null ? null : (moment - min(0)) / 60_000;
};

let frames: ((time: number) => void)[] = [];
/** Draws one picture so many milliseconds later. */
function frame(ms: number): void {
  vi.advanceTimersByTime(ms);
  const all = frames;
  frames = [];
  for (const draw of all) draw(performance.now());
}

beforeEach(() => {
  vi.useFakeTimers({ now: min(30) });
  frames = [];
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("requestAnimationFrame", (draw: (time: number) => void) => frames.push(draw));
  useShell.setState({ host: { state: "ready", version: "1" } });
  useView.setState({ project: "p" });
  const calls = [madeCall(A, { state: "working" })];
  const made = madePlan([], { created: min(0) });
  useData.setState({ plans: { p: made }, calls });
  useRecorded.setState({ project: "p", model: build(events, made, calls), state: "ready" });
  useTimeline.setState(useTimeline.getInitialState(), true);
});
afterEach(() => {
  toNow();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the moments it stops at", () => {
  it("are starts, ends, saves, checks, requests, answers, decisions and what the plan became", () => {
    const model = build(events, null, [madeCall(A)]);
    expect(stopsOf(model)).toEqual(STOPS.map(min));
  });

  it("go one by one backwards to the start of the plan and forwards to now", () => {
    const seen = STOPS.map(() => (before(), at()));
    expect(seen).toEqual(STOPS.toReversed());
    before();
    expect(at()).toBe(0);
    before();
    expect(at()).toBe(0);
    expect(STOPS.map(() => (next(), at()))).toEqual(STOPS);
    next();
    expect(at()).toBeNull();
    next();
    expect(at()).toBeNull();
  });

  it("end at the last news while the host is away", () => {
    vi.setSystemTime(min(13));
    useShell.setState({ host: { state: "away" } });
    vi.setSystemTime(min(40));
    toStart();
    const seen: (number | null)[] = [];
    for (let i = 0; i < 6; i++) seen.push((next(), at()));
    expect(seen).toEqual([1, 5, 10, 12, null, null]);
  });
});

it("a moment that something names is shown, and one that is nearly now is now", () => {
  toMoment(min(10));
  expect(at()).toBe(10);
  toMoment(min(30) - 500);
  expect(at()).toBeNull();
  toMoment(min(-20));
  expect(at()).toBe(0);
});

describe("the line that runs", () => {
  it("goes a minute in a second from the moment on screen until it is now", () => {
    toMoment(min(28));
    play();
    for (let i = 0; i < 10; i++) frame(100);
    expect(at()).toBeCloseTo(29, 1);
    for (let i = 0; i < 12; i++) frame(100);
    expect(at()).toBeNull();
    expect(useTimeline.getState().playing).toBe(false);
    expect(frames).toEqual([]);
  });

  it("begins at the start when it is now, and stands still when it is stopped", () => {
    play();
    expect(at()).toBe(0);
    frame(100);
    stop();
    const stood = at();
    frame(100);
    frame(100);
    expect(at()).toBe(stood);
  });

  it("runs once, however often it is stopped and begun", () => {
    toMoment(min(10));
    play();
    stop();
    play();
    frame(100);
    frame(100);
    expect(at()).toBeCloseTo(10.2, 2);
  });

  it("goes by whole minutes where the system asks for no movement", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    toMoment(min(10));
    play();
    frame(400);
    frame(400);
    expect(at()).toBe(10);
    frame(400);
    expect(at()).toBeGreaterThanOrEqual(11);
  });
});

describe("what the board shows", () => {
  it("has the line left of 54% of it, and the end of the plan at its right", () => {
    // 50 minutes, now at 12:30 and the end at 13:00: the right edge is 27 minutes after now.
    expect(followed(min(30), 50, min(60), min(0))).toBe(min(7));
    // The end is near: six minutes of room behind it, but never less than a fifth of the board.
    expect(followed(min(60), 50, min(65), min(0))).toBe(min(21));
    expect(followed(min(60), 50, null, min(0))).toBe(min(20));
    // Never before the plan.
    expect(followed(min(5), 50, null, min(0))).toBe(min(0));
  });

  it("stays as it is while the moment is on it", () => {
    expect(showing(min(20), min(0), 50, min(0))).toBe(min(0));
    expect(showing(min(5), min(30), 50, min(0))).toBe(min(-2));
    expect(showing(min(90), min(0), 50, min(0))).toBe(min(55));
  });

  it("leaves the edge to the board that follows now, unless the moment is not on it", () => {
    before();
    expect(useTimeline.getState().from).toBeNull();
    useTimeline.getState().set({ span: 10 });
    toMoment(min(3));
    expect(useTimeline.getState().from).toBe(min(0));
    toNow();
    expect(useTimeline.getState().from).toBeNull();
  });
});
