// @vitest-environment jsdom
// What goes to the host for a message, a pause and the rest, and what becomes of a refused one.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Call } from "../../shared/app.ts";
import { PRESS_MS, useDecisions } from "../state/decide.ts";
import { useShell } from "../state/shell.ts";
import { call, fakeBridge, type FakeBridge } from "../state/testing.ts";
import { useControl } from "./control.ts";
import { useSend } from "./send.ts";

let bridge: FakeBridge;
// One clock for the whole file: the store remembers the last press from one test to the next.
beforeAll(() => vi.useFakeTimers({ toFake: ["performance"] }));
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  later();
  bridge = fakeBridge();
  window.lemonade = bridge;
  useShell.setState({ host: { state: "ready", version: "1" } });
  useDecisions.setState({}, true);
});
afterEach(cleanup);
/** The next press is no second one of a double click. */
const later = () => vi.advanceTimersByTime(PRESS_MS + 1);
/** What was asked last, without the change it goes under. */
const last = () => {
  const { method, params } = bridge.asked.at(-1)!;
  const { change: _change, command: _command, ...rest } = params;
  return [method, rest];
};
let made = 0;
/** One that no other test has said anything of. */
const one = (change: Partial<Call> = {}) => call(`c${made++}`, { session: 7, ...change });
const paused = { by: "hooks", send: "turn", why: null, hold: "pause" } as const;

it("sends the words, and goes on with them where the conversation is paused", async () => {
  const at = renderHook(({ to }) => useSend(to), { initialProps: { to: one() } });
  act(() => void at.result.current.send("  Use fixtures \n"));
  expect(last()).toEqual(["session.send", { session: 7, text: "Use fixtures" }]);
  expect(at.result.current.busy).toBe(true);
  await act(() => bridge.asked.at(-1)!.answer({}));
  expect(at.result.current.busy).toBe(false);

  at.rerender({ to: one({ reach: paused }) });
  later();
  act(() => void at.result.current.send("Go on"));
  expect(last()).toEqual(["session.continue", { session: 7, text: "Go on" }]);
  await act(() => bridge.asked.at(-1)!.answer({}));
  later();
  act(() => void at.result.current.send(" "));
  expect(last()).toEqual(["session.continue", { session: 7 }]);
});

it("sends nothing without words, without a way and without the host", async () => {
  const never = { by: "hooks", send: "never", why: null, hold: null } as const;
  for (const [to, text] of [
    [one(), "  "],
    [one({ reach: never }), "Hello"],
    [one({ session: null }), "Hello"],
    [null, "Hello"],
  ] as const) {
    const { result } = renderHook(() => useSend(to));
    expect(await result.current.send(text)).toBe(false);
  }
  useShell.setState({ host: { state: "away" } });
  const { result } = renderHook(() => useSend(one()));
  expect(result.current.isReady).toBe(false);
  expect(await result.current.send("Hello")).toBe(false);
  expect(bridge.asked).toEqual([]);
});

it("keeps the reason of a refused message for whoever draws the conversation next", async () => {
  const to = one();
  const first = renderHook(() => useSend(to));
  let isTaken: Promise<boolean> | undefined;
  act(() => void (isTaken = first.result.current.send("Hello")));
  await act(() => bridge.asked.at(-1)!.refuse("invalid", "Not now."));
  expect(await isTaken).toBe(false);
  first.unmount();
  const next = renderHook(() => useSend(to));
  expect(next.result.current.refused).toBe("Not now.");
  // Words of another place are another matter.
  expect(renderHook(() => useSend(to, "notice")).result.current.refused).toBeNull();
  // The second press of a double click changes nothing of it.
  act(() => void next.result.current.send("Hello"));
  expect(next.result.current.refused).toBe("Not now.");
  act(() => next.result.current.forget());
  expect(next.result.current.refused).toBeNull();
});

it("sends words whose answer was lost under the same change, and later words under a new one", async () => {
  const { result } = renderHook(() => useSend(one()));
  const changes = () => bridge.asked.map(({ params }) => params.change);
  act(() => void result.current.send("Hello"));
  await act(() => bridge.asked.at(-1)!.refuse("internal", "The host went away."));
  later();
  act(() => void result.current.send("Hello"));
  await act(() => bridge.asked.at(-1)!.answer({}));
  expect(changes()[1]).toBe(changes()[0]);
  later();
  act(() => void result.current.send("Hello"));
  expect(changes()).toHaveLength(3);
  expect(changes()[2]).not.toBe(changes()[0]);
});

it("asks for each deed, and work in a copy for all its agents", () => {
  const working = one({ state: "working" });
  const copy = one({ state: "working", origin: "app", run: "run-1" });
  for (const [to, deed, method, params] of [
    [working, "pause", "session.pause", { session: 7 }],
    [working, "stop", "session.stop", { session: 7 }],
    [one({ reach: paused }), "continue", "session.continue", { session: 7 }],
    [one({ state: "ended" }), "goOn", "session.resume", { session: 7 }],
    [copy, "pause", "session.pause", { session: 7 }],
    [copy, "stop", "coderun.cancel", { run: "run-1" }],
  ] as const) {
    later();
    const { result } = renderHook(() => useControl(to));
    act(() => void result.current.press(deed));
    expect(last()).toEqual([method, params]);
    expect(result.current).toMatchObject({ doing: deed, off: true });
  }
});

it("is off until the conversation shows what was pressed, and says why it was refused only there", async () => {
  const to = one({ state: "working" });
  const at = renderHook((props: { to: Call }) => useControl(props.to), { initialProps: { to } });
  act(() => void at.result.current.press("pause"));
  await act(() => bridge.asked.at(-1)!.answer({}));
  expect(at.result.current).toMatchObject({ doing: "pause", off: true });
  at.rerender({ to: { ...to, reach: paused } });
  expect(at.result.current).toMatchObject({ doing: null, off: false, deeds: ["continue"] });

  later();
  act(() => void at.result.current.press("continue"));
  await act(() => bridge.asked.at(-1)!.refuse("invalid", "It is not paused."));
  expect(at.result.current).toMatchObject({
    doing: null,
    off: false,
    refused: "It is not paused.",
  });
  expect(renderHook(() => useControl({ ...to, reach: paused })).result.current.refused).toBeNull();
  at.rerender({ to });
  expect(at.result.current.refused).toBeNull();
});
