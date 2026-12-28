// @vitest-environment jsdom
// Only what changed is drawn again (docs/desktop.md 17): news of a step, a request or a file that the
// decisions do not show draw none of them, and a running playhead draws the files only when one left.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEvent } from "../../../shared/app.ts";
import type { Decision } from "../../../shared/journal.ts";
import type { Plan } from "../../../shared/plan.ts";
import { setLanguage } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { forgetLoaded } from "../../state/loaded.ts";
import { useShell } from "../../state/shell.ts";
import { fakeBridge, request, settle, type FakeBridge } from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import { useRecorded } from "../data/index.ts";
import { selectDecision, showAt, usePro } from "../state.ts";
import { build } from "../timeline/calc/index.ts";
import Decisions, { ChangedAfter, DecisionProperties } from "./index.tsx";

/** Each decision asks this whenever it is drawn, and each file for its time. */
const drawn = vi.hoisted(() => ({ texts: [] as string[], times: 0 }));
vi.mock("./ledger.ts", async (original) => {
  const all = await original<typeof import("./ledger.ts")>();
  return {
    ...all,
    wordsIn: (value: string) => {
      drawn.texts.push(value);
      return all.wordsIn(value);
    },
    whenText: (...args: Parameters<typeof all.whenText>) => {
      drawn.times += 1;
      return all.whenText(...args);
    },
  };
});

const PROJECT = "one";
const NOW = new Date(2026, 11, 25, 14, 0).getTime();
const MINUTE = 60_000;
let bridge: FakeBridge;

const decision = (id: number): Decision => ({
  ...{ id, number: id, workspace: PROJECT, key: `${id}`, value: `Text ${id}` },
  ...{ status: "assumption", actor: "codex", session: 1, episode: null, event: null },
  ...{ rationale: null, paths: ["a.ts"], supersedes: null, replacedBy: null },
  ...{ created: NOW - id * MINUTE, confirmed: null, seq: id },
});
const edit = (id: number, minute: number) =>
  ({
    ...{ id, seq: id, at: NOW + minute * MINUTE, until: NOW + minute * MINUTE, kind: "edit" },
    ...{ agent: "codex", call: null, subagent: null, prompt: null, step: null, run: null },
    ...{ files: [`${id}.ts`], created: [], deleted: [], ok: null, tests: null },
  }) as unknown as AppEvent;
const events = [edit(1, 10), edit(2, 20), edit(3, 30)];

/** What was drawn while something happened. */
async function drawnBy(happen: () => void): Promise<typeof drawn> {
  Object.assign(drawn, { texts: [], times: 0 });
  await act(async () => {
    happen();
    await settle();
  });
  return drawn;
}
const answer = async () => {
  await settle();
  for (const asked of bridge.open())
    await asked.answer(
      asked.method === "journal.decisions"
        ? { decisions: [decision(1), decision(2)] }
        : asked.method === "approval.rules"
          ? { rules: [] }
          : { sets: [], files: [] },
    );
};

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  setLanguage("en");
  bridge = fakeBridge();
  vi.stubGlobal("lemonade", bridge);
  useShell.setState(
    { ...useShell.getInitialState(), host: { state: "ready", version: "1" } },
    true,
  );
  useData.setState(useData.getInitialState(), true);
  useView.setState({ ...useView.getInitialState(), project: PROJECT }, true);
  usePro.setState(usePro.getInitialState(), true);
  useRecorded.setState({ project: PROJECT, state: "ready", model: build(events, null, []) });
});
afterEach(() => {
  cleanup();
  forgetLoaded();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("a step, a request or a file that changed draws no decision", async () => {
  render(
    <>
      <Decisions />
      <DecisionProperties decision={1} />
    </>,
  );
  await act(answer);
  expect(document.body.textContent).toContain("Text 2");

  const step = () =>
    useData.setState({ plans: { [PROJECT]: { id: "p", steps: [] } as unknown as Plan } });
  expect((await drawnBy(step)).texts).toEqual([]);
  const file = () => useRecorded.setState({ model: build([...events, edit(4, 40)], null, []) });
  expect((await drawnBy(file)).texts).toEqual([]);
  const asked = () => useData.setState({ requests: [{ ...request("r", { project: PROJECT }) }] });
  expect((await drawnBy(asked)).texts).toEqual([]);
});

it("choosing a decision draws the table and not the permissions' question again", async () => {
  render(<Decisions />);
  await act(answer);
  const before = bridge.asked.length;
  expect((await drawnBy(() => selectDecision(2))).texts.length).toBeGreaterThan(0);
  expect(bridge.asked.length).toBe(before);
});

it("a running playhead draws the files again only when one of them left the list", async () => {
  usePro.setState({ at: NOW });
  const Side = () => <ChangedAfter at={usePro((pro) => pro.at)!} />;
  render(<Side />);
  await act(answer);
  const said = () => document.querySelectorAll('[role="option"]').length;
  expect(said()).toBe(3);

  // The time in the heading goes on, the files stay as they are drawn.
  expect((await drawnBy(() => showAt(NOW + 5 * MINUTE))).times).toBe(0);
  expect((await drawnBy(() => showAt(NOW + 9 * MINUTE))).times).toBe(0);
  expect((await drawnBy(() => showAt(NOW + 15 * MINUTE))).times).toBeGreaterThan(0);
  expect(said()).toBe(2);
});
