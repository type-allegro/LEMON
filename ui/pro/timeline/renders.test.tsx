// @vitest-environment jsdom
// Only what changed is drawn again (docs/desktop.md section 17): one event draws one lane, and time
// that passes or a hand that moves the picture draws none.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEvent } from "../../../shared/app.ts";
import { setLanguage } from "../../l10n/index.ts";
import { useShell } from "../../state/shell.ts";
import { useRecorded } from "../data/index.ts";
import { selectTask, showAt, usePro } from "../state.ts";
import { MINUTE, NOON, made, madeCall, madePlan, madeStep } from "./calc/madeEvents.ts";
import { add, build } from "./calc/index.ts";
import Timeline from "./index.tsx";
import { pan, useStage, zoom } from "./stage.ts";

/** Every lane asks for the word of each of its clips. */
const drawn = vi.hoisted(() => ({ clips: [] as number[] }));
vi.mock("./words.ts", async (original) => {
  const words = await original<typeof import("./words.ts")>();
  return {
    ...words,
    clipWord: (clip: { kind: "read"; mark: null; from: number }) => {
      drawn.clips.push(clip.from);
      return words.clipWord(clip);
    },
  };
});

const min = (minutes: number) => NOON + minutes * MINUTE;
const STEPS = ["a", "b", "c"];
/** Two lanes in the first track, one in each of the others. */
const events: AppEvent[] = STEPS.flatMap((step, i) => [
  made(10 * i + 1, "read", min(-30 + i), { step, call: `codex/${step}`, actor: "codex" }),
  made(10 * i + 2, "edit", min(-20 + i), {
    ...{ step, call: `codex/${step}`, actor: "codex" as const, until: null },
  }),
]);
events.push(made(100, "read", min(-25), { step: "a", call: "cursor/a", actor: "cursor" }));
const calls = STEPS.map((step) => madeCall(`codex/${step}`, { state: "working" }));
const plan = madePlan(
  STEPS.map((step, i) =>
    madeStep(step, { state: "doing", owners: [`codex/${step}`], started: min(-30 + i) }),
  ),
);

/** The lanes that were drawn while something happened, each by its first clip, in minutes. */
async function lanesBy(happen: () => void): Promise<number[]> {
  drawn.clips = [];
  await act(async () => happen());
  return [...new Set(drawn.clips)].map((from) => (from - NOON) / MINUTE).sort((a, b) => a - b);
}
const news = (...more: AppEvent[]) =>
  useRecorded.setState(({ model }) => ({ model: add(model, more) }));
const variable = (name: string) =>
  parseFloat(document.querySelector<HTMLElement>(".timeline-tracks")!.style.getPropertyValue(name));

beforeEach(async () => {
  vi.useFakeTimers({
    now: NOON,
    toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
  });
  vi.stubGlobal("matchMedia", () => ({
    ...{ matches: false, addEventListener() {}, removeEventListener() {} },
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1204);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(166);
  setLanguage("en");
  useShell.setState({ host: { state: "ready", version: "1" } } as never);
  useStage.setState(useStage.getInitialState(), true);
  usePro.setState(usePro.getInitialState(), true);
  useRecorded.setState({ project: "p", state: "ready", model: build(events, plan, calls) });
  render(<Timeline />);
  await act(async () => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("draws every lane at first", () => {
  expect(document.querySelectorAll(".timeline-lane")).toHaveLength(4);
  expect(new Set(drawn.clips).size).toBeGreaterThanOrEqual(4);
});

it("one new event draws one lane again", async () => {
  const read = made(200, "read", min(-1), { step: "b", call: "codex/b", actor: "codex" });
  const lanes = await lanesBy(() => news(read));
  // The lane of b, whose first clip began 29 minutes ago.
  expect(lanes[0]).toBe(-29);
  expect(lanes.filter((from) => from <= -25)).toEqual([-29]);
});

it("time that passes draws no lane, and the picture moves", async () => {
  const left = variable("--timeline-left");
  const now = variable("--timeline-now");
  const lanes = await lanesBy(() => vi.advanceTimersByTime(50_000));
  expect(lanes).toEqual([]);
  // 26 pixels a minute, drawn at each half of one.
  expect(variable("--timeline-left") - left).toBeGreaterThan(20);
  expect(variable("--timeline-now") - now).toBeCloseTo(variable("--timeline-left") - left, 1);
});

it("at an earlier time the ground stands still and now goes on", async () => {
  await act(async () => showAt(min(-10)));
  const left = variable("--timeline-left");
  const now = variable("--timeline-now");
  const lanes = await lanesBy(() => vi.advanceTimersByTime(20_000));
  expect(variable("--timeline-left")).toBe(left);
  expect(variable("--timeline-now") - now).toBeGreaterThan(7);
  expect(lanes).toEqual([]);
});

it("the minutes in the heads count without the lanes", async () => {
  const text = () => document.querySelector(".timeline-time")!.textContent;
  expect(text()).toBe("20 min");
  expect(await lanesBy(() => vi.advanceTimersByTime(62_000))).toEqual([]);
  expect(text()).toBe("21 min");
});

it("a hand that moves the picture draws no lane", async () => {
  const left = variable("--timeline-left");
  expect(await lanesBy(() => pan(40))).toEqual([]);
  expect(variable("--timeline-left") - left).toBeCloseTo(-40, 1);
});

it("a task that is chosen draws no lane", async () => {
  expect(await lanesBy(() => selectTask("step:c"))).toEqual([]);
  const [chosen] = document.querySelectorAll('[aria-selected="true"][data-track]');
  expect(chosen!.getAttribute("data-track")).toBe("step:c");
});

it("a line of time that moves draws only the lanes it runs through", async () => {
  await act(async () => showAt(min(-10)));
  expect(document.querySelectorAll(".timeline-late").length).toBeGreaterThan(0);
  // What goes on at -10 is cut there. The one clip of Cursor was over at -25.
  const lanes = await lanesBy(() => showAt(min(-9)));
  expect(lanes.length).toBeGreaterThan(0);
  expect(lanes).not.toContain(-25);
});

/** How often the picture was drawn anew in 10 s. */
async function steps(): Promise<number> {
  const places = new Set([variable("--timeline-now")]);
  for (let i = 0; i < 100; i++) {
    await act(async () => vi.advanceTimersByTime(100));
    places.add(variable("--timeline-now"));
  }
  return places.size - 1;
}

it("while an agent works the picture glides, and at rest it takes one step a second at most", async () => {
  const young = made(1, "read", min(-1), {
    ...{ step: "a", call: "codex/a", actor: "codex" as const, until: min(-1) + 1000 },
  });
  const ended = calls.map((call) => ({ ...call, state: "idle" as const }));
  const show = (of: typeof calls, state: "doing" | "done") =>
    act(async () => {
      const steps = plan!.steps.map((step) => ({ ...step, state }));
      const model = build([young], { ...plan!, steps }, of);
      useRecorded.setState({ from: null, model });
    });
  await show(calls, "doing");
  // 5 minutes on 1,204 pixels: four pixels a second, drawn at each half of one.
  expect(await steps()).toBeGreaterThan(60);
  // A step stays in progress between two turns, in which nobody works on it.
  for (const state of ["doing", "done"] as const) {
    await show(ended, state);
    const calm = await steps();
    expect(calm, state).toBeGreaterThanOrEqual(9);
    expect(calm, state).toBeLessThanOrEqual(10);
  }
});

/** How many minutes the line holds. */
const held = () => {
  const { width, perPx } = useStage.getState().scale!;
  return Math.round((width * perPx) / MINUTE);
};
const begins = (at: number) =>
  act(async () => {
    const first = made(1, "read", at, { step: "a", call: "codex/a", actor: "codex" });
    useRecorded.setState({ from: null, model: build([first], plan, calls) });
  });
const later = (minutes: number) => act(async () => vi.advanceTimersByTime(minutes * MINUTE));

it("a young conversation has the line for itself, which grows by itself", async () => {
  expect(held()).toBe(46);
  await begins(min(-1));
  expect(held()).toBe(5);
  await later(3);
  expect(held()).toBe(5);
  await later(2);
  expect(held()).toBe(10);
  await later(6);
  expect(held()).toBe(20);
  await later(10);
  expect(held()).toBe(46);
});

it("a person who zoomed, moved or looks at an earlier time is not disturbed", async () => {
  await begins(min(-1));
  await act(async () => showAt(min(-1)));
  await later(6);
  expect(held()).toBe(5);
  await act(async () => showAt(null));
  await later(1);
  expect(held()).toBe(10);
  await act(async () => zoom(1.2));
  await later(8);
  expect(held()).toBe(12);
});

it("it stays as it is while older events are still to be read", async () => {
  await act(async () => {
    const first = made(1, "read", min(-1), { step: "a", call: "codex/a", actor: "codex" });
    useRecorded.setState({ from: min(-1), model: build([first], plan, calls) });
  });
  expect(held()).toBe(46);
});
