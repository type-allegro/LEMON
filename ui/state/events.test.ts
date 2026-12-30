// What the main process tells of a newer version and of the paired computers, and how much work an
// update would stop for.
import { beforeEach, expect, it, vi } from "vitest";
import { startData, useData } from "./data.ts";
import { listen } from "./events.ts";
import { useShell } from "./shell.ts";
import {
  computer,
  fakeBridge,
  newer,
  pairOffer,
  reminder,
  state,
  type FakeBridge,
} from "./testing.ts";
import { useView } from "./view.ts";

let bridge: FakeBridge;
let stops: (() => void)[] = [];

beforeEach(() => {
  stops.forEach((stop) => stop());
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  useData.setState(useData.getInitialState(), true);
  bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  stops = [startData(), listen()];
});

it("knows of no newer version before the first event, and keeps the last one", () => {
  const update = () => useShell.getState().update;
  expect(update()).toEqual({ state: "none" });
  const told = [
    newer.found("2.0.0"),
    newer.working("2.0.0", "getting", 1, 9),
    newer.failed("2.0.0", { code: "update.failed.get", args: {}, text: "" }),
    newer.found("2.1.0", false),
    { state: "none" } as const,
  ];
  for (const one of told) {
    bridge.send({ type: "update", update: one });
    expect(update()).toEqual(one);
  }
});

it("knows of no computer before the first event, and keeps the last list with its offer", () => {
  const known = () => {
    const { computers, offer } = useShell.getState();
    return { computers, offer };
  };
  expect(known()).toEqual({ computers: [], offer: null });
  const told = [
    { computers: [computer("nas", 1)], offer: pairOffer(600_000) },
    { computers: [computer("nas", 1, { state: "away" }), computer("studio", 2)], offer: null },
    { computers: [], offer: null },
  ];
  for (const one of told) {
    bridge.send({ type: "computers", ...one });
    expect(known()).toEqual(one);
  }
});

it("keeps the name this computer has on the others, and hears each news of one of them", () => {
  const { self, farNews } = useShell.getState();
  expect([self, farNews]).toEqual([null, null]);
  const me = { computer: "h-00000000000000ff", name: "laptop" };
  bridge.send({ type: "computers", computers: [], offer: null, self: me });
  expect(useShell.getState().self).toEqual(me);
  // A main process that does not know it yet says nothing of it.
  bridge.send({ type: "computers", computers: [], offer: null });
  expect(useShell.getState().self).toBeNull();
  const heard: unknown[] = [];
  const stop = useShell.subscribe((now, before) => {
    if (now.farNews !== before.farNews) heard.push(now.farNews);
  });
  const news = { computer: computer("nas", 1).ref, seq: 7 };
  bridge.send({ type: "farNews", ...news });
  bridge.send({ type: "farNews", ...news });
  stop();
  expect(heard).toEqual([news, news]);
});

it("knows of no notification that waits before the first event, and keeps the last list", () => {
  expect(useShell.getState().reminders).toEqual([]);
  const reminders = [reminder("claude-code/a", 7_200_000)];
  for (const list of [reminders, []]) {
    bridge.send({ type: "reminders", reminders: list });
    expect(useShell.getState().reminders).toEqual(list);
  }
});

it("keeps how much work runs, also when an answer leaves it out", async () => {
  const running = () => useData.getState().running;
  expect(running()).toBe(0);
  bridge.host("ready");
  await bridge.open()[0]!.answer({ ...state(5), running: 2 });
  expect(running()).toBe(2);
  // The host leaves out what did not change since the last answer.
  bridge.send({ type: "news", seq: 6 });
  const { running: _, ...same } = { ...state(6), running: 0 };
  await bridge.open()[0]!.answer(same);
  expect(useData.getState().seq).toBe(6);
  expect(running()).toBe(2);
  bridge.send({ type: "news", seq: 7 });
  await bridge.open()[0]!.answer({ ...state(7), running: 0 });
  expect(running()).toBe(0);
});
