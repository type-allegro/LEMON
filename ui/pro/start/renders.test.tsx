// @vitest-environment jsdom
// Only what changed is drawn again (docs/desktop.md 17): a message is drawn when it comes, and what
// happens elsewhere in the project draws neither a message nor a version.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEvent, AppState, Comparison } from "../../../shared/app.ts";
import { setLanguage } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useShell } from "../../state/shell.ts";
import { call, fakeBridge, project, request, settle, state } from "../../state/testing.ts";
import type { FakeBridge } from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import { forgetWords } from "../../state/words.ts";
import { useRecorded } from "../data/index.ts";
import { build } from "../timeline/calc/index.ts";
import { made, MINUTE, NOON } from "../timeline/calc/madeEvents.ts";
import Compare from "./compare.tsx";
import { WorkProperties } from "./work.tsx";

const drawn = vi.hoisted(() => ({ messages: [] as string[], tables: 0 }));
/** Every message asks this for its words each time it is drawn. */
vi.mock("../../common/asks/markdown.ts", async (load) => {
  const real = await load<typeof import("../../common/asks/markdown.ts")>();
  return {
    ...real,
    wordsOf: (text: string) => {
      drawn.messages.push(text);
      return real.wordsOf(text);
    },
  };
});
/** And the table of the versions for its places. */
vi.mock("./calc/versions.ts", async (load) => {
  const real = await load<typeof import("./calc/versions.ts")>();
  return {
    ...real,
    placesOf: (of: Comparison) => {
      drawn.tables += 1;
      return real.placesOf(of);
    },
  };
});

const HERE = "claude-code/here";
const OTHER = "codex/other";
const at = (minute: number) => NOON + minute * MINUTE;
const text = (words: string) => ({ text: words, code: "made", args: {} });
const here = { call: HERE, actor: "claude-code" } as const;
const other = { call: OTHER, actor: "codex" } as const;
const CALLS = [
  call(HERE, { project: "one", origin: "app", session: 7 }),
  call(OTHER, { project: "one" }),
];
const FIRST: AppEvent[] = [
  made(1, "prompt", at(0), { ...here, prompt: null, text: text("Group the list") }),
  made(2, "message", at(1), { ...here, prompt: 1, text: text("Each month has a heading") }),
  made(3, "prompt", at(2), { ...other, prompt: null, text: text("Read limits") }),
];
const VERSION = { places: [{ start: 1, lines: ["a"] }], checks: null };
const COMPARED: Comparison = {
  ...{ run: "r", path: "a.ts", symbol: null, files: [{ path: "a.ts", taken: null }] },
  base: VERSION,
  sides: (["a", "b"] as const).map((agent) => ({
    ...VERSION,
    ...{ agent, tools: ["codex"], says: null, assumed: [], attempts: 1, took: 60_000 },
  })),
  examples: [],
};

const answers: Record<string, unknown> = {
  "app.compare": COMPARED,
  // Nothing more than what a test records.
  "app.events": { events: [], more: false, seq: 0 },
  "app.words": { words: [] },
  "coderun.list": { runs: [] },
};

let events: AppEvent[];
let known: AppState;
let bridge: FakeBridge;

async function drawnBy(happen: () => void): Promise<{ messages: string[]; tables: number }> {
  drawn.messages = [];
  drawn.tables = 0;
  await act(async () => {
    happen();
    await settle();
  });
  // An answer can lead to the next question.
  for (let round = 0; bridge.open().length > 0 && round < 5; round++)
    await act(async () => {
      for (const asked of bridge.open()) await asked.answer(answers[asked.method]);
    });
  return { messages: drawn.messages, tables: drawn.tables };
}
const record = (more: AppEvent[]) => {
  events = [...events, ...more];
  useRecorded.setState(({ changed }) => ({
    ...{ project: "one", state: "ready", changed: changed + 1 },
    model: build(events, null, known.calls ?? []),
  }));
};
const tell = (change: Partial<AppState>) => {
  known = { ...known, ...change, seq: known.seq + 1 };
  useData.setState(known);
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  setLanguage("en");
  forgetWords();
  events = [];
  known = state(1, { calls: CALLS, projects: [project("one")] });
  bridge = fakeBridge();
  window.lemonade = bridge;
  useShell.setState(
    { ...useShell.getInitialState(), host: { state: "ready", version: "1" } },
    true,
  );
  useView.setState({ ...useView.getInitialState(), project: "one" }, true);
  useData.setState(known);
  record(FIRST);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("a new message is drawn, and no other one", async () => {
  await drawnBy(() => void render(<WorkProperties task="prompt:1" meant={null} />));
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  const { messages } = await drawnBy(() =>
    record([made(4, "message", at(3), { ...here, prompt: 1, text: text("Now the checks") })]),
  );
  expect(messages).toEqual(["Now the checks"]);
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
});

it("the whole text of a message takes the place of its line, and draws no other one", async () => {
  await drawnBy(() => void render(<WorkProperties task="prompt:1" meant={null} />));
  forgetWords();
  const whole = "Each month has a heading\n\n- with its **sum**\n- and `all` lines";
  answers["app.words"] = { words: [{ event: 4, text: whole }] };
  const next = made(4, "message", at(3), { ...here, prompt: 1, text: text("Each month…") });
  const { messages } = await drawnBy(() => record([next]));
  answers["app.words"] = { words: [] };
  // First its line, for the text comes later.
  expect(messages).toEqual(["Each month…", ...whole.split("\n")]);
  const last = screen.getAllByRole("listitem").at(-1)!.querySelector("p")!;
  expect(last.textContent).toBe("Each month has a heading\n\n- with its sum\n- and all lines");
  expect([...last.children].map(({ localName }) => localName)).toEqual(["strong", "code"]);
});

it("a step, a request and a file of other work draw no message", async () => {
  await drawnBy(() => void render(<WorkProperties task="prompt:1" meant={null} />));
  const file = await drawnBy(() =>
    record([made(5, "edit", at(4), { ...other, prompt: 3, files: ["a.ts"] })]),
  );
  expect(file.messages).toEqual([]);
  const asked = await drawnBy(() =>
    tell({ requests: [request("q", { project: "one", call: OTHER })] }),
  );
  expect(asked.messages).toEqual([]);
  const moved = await drawnBy(() =>
    tell({ calls: CALLS.map((one) => (one.id === OTHER ? { ...one, state: "waiting" } : one)) }),
  );
  expect(moved.messages).toEqual([]);
});

it("the versions are drawn again for news about them alone", async () => {
  const first = await drawnBy(() => void render(<Compare run="r" path="a.ts" />));
  expect(first.tables).toBeGreaterThan(0);
  expect((await drawnBy(() => tell({ requests: [request("q", { project: "one" })] }))).tables).toBe(
    0,
  );
  const edit = made(6, "edit", at(5), { ...other, prompt: 3, files: ["b.ts"] });
  expect((await drawnBy(() => record([edit]))).tables).toBe(0);
});
