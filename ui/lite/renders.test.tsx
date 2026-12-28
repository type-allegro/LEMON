// @vitest-environment jsdom
// Only what changed is drawn again (docs/desktop.md 17): one step, one request, a minute, and news
// that have nothing to do with the map. And what the stage does in between is not React's work.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppState } from "../../shared/app.ts";
import type { Plan, PlanStep } from "../../shared/plan.ts";
import { sample } from "../../tests/ui/map/plans.ts";
import { setLanguage } from "../l10n/index.ts";
import { startData } from "../state/data.ts";
import { listen } from "../state/events.ts";
import { runCommand } from "../state/keys.ts";
import { useShell } from "../state/shell.ts";
import {
  call,
  fakeBridge,
  project,
  request,
  settings,
  settle,
  state,
  type FakeBridge,
} from "../state/testing.ts";
import { useView } from "../state/view.ts";
import Lite from "./index.tsx";

/** Every block asks this each time it is drawn, with its name. */
const drawn = vi.hoisted(() => ({ blocks: [] as string[] }));
vi.mock("./letters.ts", () => ({
  isLong: (name: string) => {
    drawn.blocks.push(name);
    return false;
  },
}));

const PROJECT = "one";
const START = 1_700_000_000_000;
const MINUTE = 60_000;
let known: Partial<AppState>;
let plan: Plan;
let bridge: FakeBridge;
let stops: (() => void)[] = [];

/** The blocks that were drawn while something happened. */
async function drawnBy(happen: () => void | Promise<void>): Promise<string[]> {
  drawn.blocks = [];
  await act(async () => {
    await happen();
    await settle();
  });
  return [...new Set(drawn.blocks)].sort();
}
/** The host has something new. Its answer is made anew each time, as from the other process. */
const tell = (change: Partial<AppState> = {}) =>
  drawnBy(async () => {
    known = { ...known, ...change, seq: known.seq! + 1 };
    bridge.send({ type: "news", seq: known.seq! });
    await answer();
  });
async function answer(): Promise<void> {
  await settle();
  for (const asked of bridge.open()) await asked.answer(structuredClone({ ...known, plan }));
}
const change = (id: string, to: Partial<PlanStep>) => {
  plan = {
    ...plan,
    steps: plan.steps.map((one) => (one.id === id ? { ...one, ...to } : one)),
  };
};

beforeEach(async () => {
  vi.useFakeTimers({ now: START, toFake: ["Date", "setInterval", "clearInterval"] });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1440);
  // The window, and the two halves of an opened block.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.className === "lite" ? 861 : 60;
  });
  setLanguage("en");
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  const made = sample(867);
  plan = {
    ...made,
    steps: made.steps.map((one) => ({
      ...{ ...one, name: one.id },
      ...(one.state === "doing" && { owners: ["codex/c"], started: START - 3 * MINUTE }),
    })),
  };
  known = state(1, { calls: [call("codex/c")] });
  bridge = fakeBridge();
  window.lemonade = bridge;
  stops = [startData(), listen()];
  render(<Lite />);
  await drawnBy(async () => {
    bridge.send({ type: "settings", settings: settings({ project: PROJECT }) });
    bridge.host("ready");
    await answer();
    await answer();
  });
});
afterEach(() => {
  cleanup();
  stops.forEach((stop) => stop());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const all = () => document.querySelectorAll("[data-block]").length;
const textOf = (id: string) => document.querySelector(`[data-block="${id}"]`)!.textContent;

it("news without anything for the map draw no block", async () => {
  expect(all()).toBe(plan.steps.length);
  expect(await tell()).toEqual([]);
  expect(await tell({ projects: [project("one", { waiting: 3 }), project("two")] })).toEqual([]);
});

it("a step that changed is drawn, and no other one", async () => {
  change("a2", { now: "Writing the text" });
  expect(await tell()).toEqual(["a2"]);
  expect(textOf("a2")).toContain("Writing the text");
  change("c3", { part: 0.5 });
  expect(await tell()).toEqual(["c3"]);
});

it("a step that is done is drawn alone, also when others move", async () => {
  change("d1", { state: "done", part: 1 });
  expect(await tell()).toEqual(["d1"]);
});

it("a request draws the block it waits on", async () => {
  const waits = request("r", { project: PROJECT, step: "a2", at: START });
  expect(await tell({ requests: [waits] })).toEqual(["a2"]);
  expect(textOf("a2")).toContain("Waiting");
  // A second one is behind it, and the first stays what it is.
  const second = request("s", { project: PROJECT, step: "c3", at: START + 1 });
  expect(await tell({ requests: [waits, second] })).toEqual(["c3"]);
  expect(await tell({ requests: [second] })).toEqual(["a2", "c3"]);
});

it("a block says where a result goes, and that a request waits in its agent alone", async () => {
  const apply = request("r", { kind: "apply", project: PROJECT, step: "a2", at: START });
  const here = (branch: string | null) => [project(PROJECT, { branch })];
  await tell({ requests: [apply], projects: here("release/2") });
  expect(textOf("a2")).toContain("Asks to apply to release/2");
  // Its branch is another one now: only this block says so.
  expect(await tell({ projects: here(null) })).toEqual(["a2"]);
  expect(textOf("a2")).toContain("Asks to apply the changes");
  const there = { ...apply, where: "terminal", agent: "codex" } as const;
  expect(await tell({ requests: [there] })).toEqual(["a2"]);
  expect(textOf("a2")).toContain("Asking in Codex");
  expect(document.querySelector('[data-block="a2"]')!.className).toContain("lite-waiting");
});

it("a request of another project draws no block", async () => {
  expect(await tell({ requests: [request("r", { project: "two", step: "a2" })] })).toEqual([]);
});

it("minutes count without drawing a block", async () => {
  expect(textOf("a2")).toContain("3 min");
  expect(await drawnBy(() => void vi.advanceTimersByTime(2 * MINUTE))).toEqual([]);
  expect(textOf("a2")).toContain("5 min");
});

it("a block that is opened is drawn alone, with the one that closes", async () => {
  const press = (id: string) =>
    drawnBy(() => document.querySelector<HTMLElement>(`[data-block="${id}"] button`)!.click());
  expect(await press("a2")).toEqual(["a2"]);
  expect(await press("c3")).toEqual(["a2", "c3"]);
});

it("the map takes the focus when it is asked to, such as after the last answer", () => {
  expect(runCommand("focus.map")).toBe(true);
  expect(document.activeElement?.className).toBe("lite-map");
});
