// @vitest-environment jsdom
// Only what changed is drawn again (docs/desktop.md sections 14.10 and 17). The numbers of a set and
// of a file are counted by how many lines they say were added, lines by their text.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppEvent, AppRequest, ChangeSet } from "../../../shared/app.ts";
import type { ChangeEdit, ChangeFile } from "../../../shared/changes.ts";
import type { Plan, PlanStep } from "../../../shared/plan.ts";
import { useData } from "../../state/data.ts";
import { listen } from "../../state/events.ts";
import { forgetLoaded } from "../../state/loaded.ts";
import { useShell } from "../../state/shell.ts";
import { fakeBridge, settle, type FakeBridge } from "../../state/testing.ts";
import { useChanges, useRecorded } from "../data/index.ts";
import { openChanges, usePro } from "../state.ts";
import { build } from "../timeline/calc/index.ts";

const drawn = vi.hoisted(() => new Map<string, number>());
const count = (what: string) => drawn.set(what, (drawn.get(what) ?? 0) + 1);
vi.mock("../../base/index.ts", async (load) => ({
  ...(await load<typeof import("../../base/index.ts")>()),
  Counts: ({ added }: { added: number }) => {
    count(`+${added}`);
    return null;
  },
  DiffLine: ({ text }: { text: string }) => {
    count(text);
    return null;
  },
}));
const { default: Changes, Sets } = await import("./index.tsx");

const TASK = "prompt:1";
const set = (task: string, added: number): ChangeSet => ({
  ...{ task, run: null, at: 10, agents: ["codex"], reverted: false },
  files: [{ path: `${task}.ts`, status: "modified", added, removed: 0 }],
});
const event = (id: number): AppEvent => ({
  ...{ id, at: id, until: id, call: "c1", actor: "codex", subagent: null, kind: "edit", ok: true },
  ...{ text: { code: "x", args: {}, text: "" }, files: [], created: [], deleted: [] },
  ...{ lines: null, tests: null, step: null, prompt: 1 },
});
const file = (path: string, added: number, newest: number): ChangeFile => ({
  ...{ path, tree: "", status: "modified", added, removed: 0, base: 1, head: newest },
  edits: [{ event: newest, at: newest, actor: "codex", step: null } as unknown as ChangeEdit],
  verification: { then: "none", now: "none", text: { code: "", args: {}, text: "" } },
  confidence: { level: "exact", percent: null, reason: { code: "", args: {}, text: "" } },
  revertable: true,
});

let bridge: FakeBridge;
let stop = () => {};
let files: ChangeFile[];
let texts: Record<string, string>;
/** Answers everything the parts ask, as often as they do. */
async function answer() {
  for (let round = 0; round < 6; round++)
    await act(async () => {
      vi.advanceTimersByTime(100);
      for (const { method, params, answer } of bridge.open()) {
        const found = files.find(({ path }) => path === params.path);
        if (method === "changes.list") await answer(structuredClone({ files, groups: [] }));
        else if (method === "changes.file")
          await answer({ ...structuredClone(found), baseText: "", headText: texts[found!.path] });
        else await answer({ runs: [] });
      }
      await settle();
    });
}
/** What is drawn while something happens. */
async function during(run: () => void) {
  drawn.clear();
  act(run);
  await answer();
  return Object.fromEntries(drawn);
}
const tellSets = (sets: ChangeSet[]) => useChanges.setState({ sets: structuredClone(sets) });
/** The host says that something changed files. */
const news = () => useRecorded.setState(({ changed }) => ({ changed: changed + 1 }));

const SETS = [set(TASK, 1), set("prompt:2", 2), set("prompt:3", 3)];

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  forgetLoaded();
  useShell.setState(useShell.getInitialState(), true);
  bridge = fakeBridge();
  vi.stubGlobal("lemonade", bridge);
  stop = listen();
  bridge.host("ready");
  files = [file("a.ts", 11, 9), file("b.ts", 12, 8)];
  texts = { "a.ts": "a one\na two", "b.ts": "b one\nb two" };
  useRecorded.setState({ project: "p", state: "ready", model: build([event(9)], null, []) });
  useChanges.setState({ project: "p", since: 0, until: null, state: "ready", sets: SETS });
  openChanges(TASK);
  render(
    <>
      <Sets />
      <Changes />
    </>,
  );
  await answer();
});
afterEach(() => {
  stop();
  cleanup();
  usePro.setState(usePro.getInitialState(), true);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("everything is drawn at first", () => {
  for (const what of ["+1", "+2", "+3", "+11", "+12", "a one", "b two"])
    expect(drawn.has(what), what).toBe(true);
});

test("the same answers of the host draw nothing", async () => {
  expect(
    await during(() => {
      tellSets(SETS);
      news();
    }),
  ).toEqual({});
});

test("one set that changed draws its row", async () => {
  expect(await during(() => tellSets([SETS[0]!, SETS[1]!, set("prompt:3", 4)]))).toEqual({
    "+4": 1,
  });
});

test("a new set draws its row and none of the others", async () => {
  expect(await during(() => tellSets([set("prompt:4", 5), ...SETS]))).toEqual({ "+5": 1 });
});

test("one file that changed draws its heading and its new line", async () => {
  const again = await during(() => {
    files = [file("a.ts", 11, 9), file("b.ts", 13, 10)];
    texts["b.ts"] = "b one\nb two\nb three";
    news();
  });
  // It was changed last, so it stands first now, and nothing of the other file is drawn again.
  expect(again).toEqual({ "+13": 1, "b three": 1 });
});

test("the name of one step draws the row of its task", async () => {
  const plan = (name: string) =>
    ({
      steps: [
        { id: "s1", name },
        { id: "s2", name: "Two" },
      ] as PlanStep[],
    }) as Plan;
  const tell = (name: string) =>
    useRecorded.setState(({ model }) => ({ model: { ...model, plan: plan(name) } }));
  await during(() => {
    tell("One");
    tellSets([set("step:s1", 6), set("step:s2", 7)]);
  });
  expect(await during(() => tell("Uno"))).toEqual({ "+6": 1 });
});

test("a request and a check draw nothing here", async () => {
  expect(
    await during(() => {
      useData.setState({ requests: [{ id: "r", project: "p" } as AppRequest] });
      useRecorded.setState(({ checked }) => ({ checked: checked + 1 }));
    }),
  ).toEqual({});
});
