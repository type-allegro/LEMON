// @vitest-environment jsdom
// The two steps of `Until I answer` (docs/desktop.md sections 4.5 and 14.4): the host takes the value,
// then Codex's entry is written with the limit for it.
import { act as inReact, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentState } from "../../../shared/bridge.ts";
import { fakeBridge, settle, type FakeBridge } from "../../state/testing.ts";
import { useShell } from "../../state/shell.ts";
import { connect, useConnecting } from "../agents/connecting.ts";
import { UNTIL_ANSWERED, useCodexWait } from "./wait.ts";

const codex = (connected: AgentState["connected"]): AgentState => ({
  ...{ agent: "codex", version: "1.0.0", signedIn: "yes", connected, folders: [], trust: "ok" },
});
const MINUTE = 60_000;

let bridge: FakeBridge;
/** Each `connect` waits until the test answers it. */
let connects: ((failed?: { agent: "codex"; path: string; reason: string }[]) => Promise<void>)[];

const values = () => bridge.asked.filter(({ params }) => "codexWaitMs" in params);
/** The host answers what it was asked for its settings. */
const has = async (codexWaitMs: number) => {
  for (const one of bridge.open().filter(({ params }) => !("codexWaitMs" in params)))
    await one.answer({ codexWaitMs });
  await settle();
};
const take = (place: number) =>
  inReact(async () => {
    const one = values()[place]!;
    await one.answer({ codexWaitMs: one.params.codexWaitMs });
    await has(one.params.codexWaitMs as number);
  });
async function opened(codexWaitMs: number, connected: AgentState["connected"] = "yes") {
  useShell.setState({ agents: [codex(connected)], host: { state: "ready", version: "1.0.0" } });
  const row = renderHook(() => useCodexWait());
  await inReact(() => has(codexWaitMs));
  return row.result;
}

beforeEach(() => {
  bridge = fakeBridge();
  connects = [];
  bridge.act = (action) => {
    bridge.acted.push(action);
    return new Promise((resolve) =>
      connects.push((failed = []) => {
        const { agents } = useShell.getState();
        resolve({ ok: true, result: { agents, failed } } as never);
        return settle();
      }),
    );
  };
  vi.stubGlobal("lemonade", bridge);
  useConnecting.setState(useConnecting.getInitialState(), true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("nothing is sent before the person says yes", async () => {
  const row = await opened(MINUTE);
  inReact(() => row.current.choose(UNTIL_ANSWERED));
  expect(row.current).toMatchObject({ isAsked: true, value: MINUTE });
  inReact(() => row.current.cancel());
  expect(row.current).toMatchObject({ isAsked: false, value: MINUTE });
  expect(values()).toEqual([]);
});

test("Codex is connected again only after the host took the value", async () => {
  const row = await opened(MINUTE);
  inReact(() => row.current.choose(UNTIL_ANSWERED));
  inReact(() => row.current.use());
  expect(row.current).toMatchObject({ isAsked: false, value: UNTIL_ANSWERED });
  expect(bridge.acted).toEqual([]);
  await take(0);
  expect(bridge.acted).toEqual([{ do: "connect", agents: ["codex"] }]);
  await inReact(() => connects[0]!());
  expect(row.current).toMatchObject({ value: UNTIL_ANSWERED, refused: null });
});

test("a value that is left at once is written in the end, also when both were taken", async () => {
  const row = await opened(MINUTE);
  inReact(() => row.current.use());
  await take(0);
  inReact(() => row.current.choose(300_000));
  await take(1);
  // The first one still writes: the second one waits for it and is not lost.
  expect(bridge.acted).toHaveLength(1);
  await inReact(() => connects[0]!());
  expect(bridge.acted).toHaveLength(2);
  await inReact(() => connects[1]!());
  expect(bridge.acted).toHaveLength(2);
});

test("it waits for a connection that is made on another page", async () => {
  const row = await opened(MINUTE);
  void connect(["claude-code"]);
  inReact(() => row.current.use());
  await take(0);
  expect(bridge.acted).toEqual([{ do: "connect", agents: ["claude-code"] }]);
  await inReact(() => connects[0]!());
  expect(bridge.acted.at(-1)).toEqual({ do: "connect", agents: ["codex"] });
  await inReact(() => connects[1]!());
});

test("from one time to another nothing is connected", async () => {
  const row = await opened(MINUTE);
  inReact(() => row.current.choose(120_000));
  await take(0);
  expect(bridge.acted).toEqual([]);
});

test("what was disconnected meanwhile is not connected again", async () => {
  const row = await opened(UNTIL_ANSWERED, "part");
  expect(row.current.isConnected).toBe(true);
  inReact(() => row.current.choose(MINUTE));
  inReact(() => useShell.setState({ agents: [codex("no")] }));
  await take(0);
  expect(row.current.isConnected).toBe(false);
  expect(bridge.acted).toEqual([]);
});

test("while the agents are not known it is neither connected nor said to be not", async () => {
  const row = await opened(MINUTE);
  inReact(() => useShell.setState({ agents: null }));
  expect(row.current.isConnected).toBeNull();
  inReact(() => row.current.choose(UNTIL_ANSWERED));
  expect(row.current.isAsked).toBe(false);
});

test("a file that was not written stands in the row, and goes with the next choice", async () => {
  const row = await opened(MINUTE);
  inReact(() => row.current.use());
  await take(0);
  await inReact(() =>
    connects[0]!([{ agent: "codex", path: "~/.codex/hooks.json", reason: "Read-only." }]),
  );
  expect(row.current).toMatchObject({
    value: UNTIL_ANSWERED,
    refused: "~/.codex/hooks.json: Read-only.",
  });
  inReact(() => row.current.choose(MINUTE));
  expect(row.current.refused).toBeNull();
});
