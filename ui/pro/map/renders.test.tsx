// @vitest-environment jsdom
// Only what changed is drawn again (docs/desktop.md chapter 17): one step of an agent, one request,
// one file, a mark, a minute, and news that have nothing to do with the map. Moving it draws nothing.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEvent, AppState, ChangedPath } from "../../../shared/app.ts";
import type { FlowGraph } from "../../../shared/flow.ts";
import { setLanguage } from "../../l10n/index.ts";
import { startData } from "../../state/data.ts";
import { listen } from "../../state/events.ts";
import { useShell } from "../../state/shell.ts";
import {
  call,
  fakeBridge,
  project,
  request,
  settings,
  settle,
  state,
  type FakeBridge,
} from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import { startChanges, startCode, startRecorded } from "../data/index.ts";
import { selectFile, showAt, usePro } from "../state.ts";
import { graphOf } from "./calc/graph.fixture.ts";
import { eye } from "./eye.ts";
import MapView from "./index.tsx";

/** Every row asks this each time it is drawn, with its path. */
const drawn = vi.hoisted(() => ({ rows: [] as string[] }));
vi.mock("./Marks.tsx", async (importOriginal) => {
  const real = await importOriginal<typeof import("./Marks.tsx")>();
  return {
    ...real,
    wholeOf: (path: string, label: string) => {
      drawn.rows.push(path);
      return real.wholeOf(path, label);
    },
  };
});

const PROJECT = "one";
const START = new Date(2026, 5, 1, 12).getTime();
const MINUTE = 60_000;
const [A, B, C, D] = ["src/a.ts", "src/b.ts", "lib/c.ts", "lib/d.ts"] as const;
const made = graphOf({ files: [A, B, C, D], uses: [[A, C]] });

let known: Partial<AppState>;
let events: AppEvent[];
let files: ChangedPath[];
let graph: FlowGraph;
let bridge: FakeBridge;
let stops: (() => void)[] = [];

const event = (id: number, kind: AppEvent["kind"], change: Partial<AppEvent>): AppEvent => ({
  ...{ id, kind, at: START - 3 * MINUTE, until: null, call: "codex/c", actor: "codex" },
  ...{ subagent: null, ok: null, text: { code: "x", args: {}, text: "x" }, files: [] },
  ...{ created: [], deleted: [], lines: null, tests: null, step: null, prompt: null },
  ...change,
});

/** What the host says to a question. Each answer is made anew, as from the other process. */
const answers: Record<string, () => unknown> = {
  "app.state": () => known,
  "app.events": () => ({ events, more: false, seq: known.seq }),
  "app.changes": () => ({ sets: [], files }),
  "flow.graph": () => graph,
  "flow.status": () => ({ revision: graph.revision }),
  "flow.uses": () => ({ uses: [] }),
};
async function answer(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await settle();
    for (const asked of bridge.open()) {
      const result = answers[asked.method]?.();
      if (result === undefined) throw new Error(`Nobody answers ${asked.method}`);
      await asked.answer(structuredClone(result));
    }
    // The shared answers rest between two questions.
    await vi.advanceTimersByTimeAsync(300);
  }
}

/** The files whose rows were drawn while something happened. */
async function drawnBy(happen: () => void): Promise<string[]> {
  drawn.rows = [];
  await act(async () => {
    happen();
    await answer();
  });
  return [...new Set(drawn.rows)].sort();
}
const tell = (change: Partial<AppState> = {}) =>
  drawnBy(() => {
    known = { ...known, ...change, seq: known.seq! + 1 };
    bridge.send({ type: "news", seq: known.seq! });
  });

beforeEach(async () => {
  vi.useFakeTimers({
    now: START,
    toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1200);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
  setLanguage("en");
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  usePro.setState(usePro.getInitialState(), true);
  graph = made;
  files = [{ path: B, status: "modified", added: 2, removed: 1 }];
  events = [event(1, "edit", { files: [A] })];
  known = state(1, { calls: [call("codex/c")] });
  bridge = fakeBridge();
  window.lemonade = bridge;
  stops = [startData(), listen(), startRecorded(), startCode(), startChanges()];
  render(<MapView />);
  await drawnBy(() => {
    bridge.send({ type: "settings", settings: settings({ project: PROJECT }) });
    bridge.host("ready");
  });
});
afterEach(() => {
  cleanup();
  stops.forEach((stop) => stop());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const textOf = (path: string) => document.querySelector(`[data-path="${path}"]`)!.textContent;

it("news without anything for the map draw no file", async () => {
  expect(document.querySelectorAll(".map-row[data-path]").length).toBe(4);
  expect(textOf(A)).toContain("Editing3 min");
  expect(textOf(B)).toContain("+2");
  expect(await tell()).toEqual([]);
  expect(await tell({ projects: [project("one", { waiting: 3 }), project("two")] })).toEqual([]);
});

it("a step of an agent draws the file it is at, and the one it left", async () => {
  events = [
    event(1, "edit", { files: [A], until: START, ok: true }),
    event(2, "edit", { files: [D], at: START }),
  ];
  // The file below the one that was left moves up.
  expect(await tell()).toEqual([D, A, B]);
  expect(textOf(D)).toContain("Editing");
});

it("a request draws the files it would change, and the one its agent waits at", async () => {
  const waits = request("r", {
    ...{ project: PROJECT, call: "codex/c", at: START, kind: "tool" },
    detail: {
      ...{ kind: "tool", what: "command", name: "Bash", command: "make c", cwd: null },
      ...{ diff: null, input: null, reason: null, connects: null, changes: null, undo: null },
      ...{ risk: [], rule: null },
      files: [{ path: C, added: 1, removed: 0 }],
    },
  });
  expect(await tell({ requests: [waits] })).toEqual([C, A]);
  // One of another project stands below the open card. An older one is the open card itself: then no
  // file here is the one it asks about.
  const other = (at: number) => request("s", { project: "two", at });
  expect(await tell({ requests: [waits, other(START + 1)] })).toEqual([]);
  expect(await tell({ requests: [other(START - 1), waits] })).toEqual([A]);
});

it("a file that was changed is drawn, and no other one", async () => {
  files = [...files, { path: D, status: "modified", added: 7, removed: 0 }];
  events = [event(2, "edit", { files: [D], until: START, at: START, call: null, actor: "person" })];
  graph = { ...graph, revision: graph.revision + 1 };
  expect(await tell()).toEqual([D]);
  expect(textOf(D)).toContain("+7");
});

it("minutes count without drawing a file", async () => {
  expect(await drawnBy(() => void vi.advanceTimersByTime(2 * MINUTE))).toEqual([]);
  expect(textOf(A)).toContain("Editing5 min");
});

it("a file that is chosen is drawn alone, with the one that was", async () => {
  expect(await drawnBy(() => selectFile(D))).toEqual([D]);
  expect(await drawnBy(() => selectFile(B))).toEqual([D, B]);
});

it("moving the map and one step of the zoom draw no file", async () => {
  const world = document.querySelector<HTMLElement>(".map-world")!;
  const before = world.style.transform;
  expect(await drawnBy(() => eye.pan(30, 20))).toEqual([]);
  expect(await drawnBy(() => eye.step(1))).toEqual([]);
  expect(world.style.transform).not.toBe(before);
});

it("another moment draws the file somebody was at, and no other one", async () => {
  await drawnBy(() => showAt(START - MINUTE));
  expect(textOf(A)).toContain("Editing2 min");
  expect(await drawnBy(() => showAt(START - 2 * MINUTE))).toEqual([A]);
  expect(textOf(A)).toContain("Editing1 min");
});
