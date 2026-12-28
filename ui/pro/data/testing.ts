// The window of a project in Pro for the tests of what it reads: the bridge answers when a test says so.
import { vi } from "vitest";
import type { AppEvent, AppMethods, AppState } from "../../../shared/app.ts";
import { startData } from "../../state/data.ts";
import { listen } from "../../state/events.ts";
import { useShell } from "../../state/shell.ts";
import { fakeBridge, settings, settle, state, type FakeBridge } from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import { usePro } from "../state.ts";
import { MINUTE, made, NOON } from "../timeline/calc/madeEvents.ts";
import { startChanges } from "./changes.ts";
import { startCode } from "./code.ts";
import { startRecorded } from "./recorded.ts";

/** Half past two on a fixed day. */
export const NOW = NOON + 150 * MINUTE;

export interface Window {
  bridge: FakeBridge;
  /** The questions for a method, from the first to the last. */
  asked: (method: string) => FakeBridge["asked"];
  /** Answers the only open question for a method. */
  answer: (method: string, result: unknown) => Promise<void>;
  refuse: (method: string, message: string) => Promise<void>;
  /** The host says that something is new up to `seq`, and tells the state of then. */
  news: (seq: number, change?: Partial<AppState>) => Promise<void>;
  /** Time goes by. */
  wait: (ms: number) => Promise<void>;
  stop: () => void;
}

const PARTS = { recorded: startRecorded, code: startCode, changes: startChanges };

/** The project `one` is on screen and its state is known up to change 5. */
export async function openWindow(
  parts: readonly (keyof typeof PARTS)[] = ["recorded"],
  first: Partial<AppState> = {},
): Promise<Window> {
  vi.useFakeTimers({ now: NOW });
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  usePro.setState(usePro.getInitialState(), true);
  const bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  const stops = [startData(), listen()];
  // No project is on screen yet: what the test before this one read is forgotten.
  for (const start of Object.values(PARTS)) start()();

  const open = (method: string) => {
    const [only, ...more] = bridge.open().filter((asked) => asked.method === method);
    if (!only || more.length > 0) throw new Error(`${more.length + (only ? 1 : 0)} ${method} wait`);
    return only;
  };
  const wait = async (ms: number) => void (await vi.advanceTimersByTimeAsync(ms));
  const window: Window = {
    bridge,
    asked: (method) => bridge.asked.filter((asked) => asked.method === method),
    answer: (method, result) => open(method).answer(result),
    refuse: (method, message) => open(method).refuse("internal", message),
    async news(seq, change = {}) {
      bridge.send({ type: "news", seq });
      await open("app.state").answer(state(seq, change));
    },
    wait,
    stop() {
      stops.toReversed().forEach((stop) => stop());
      vi.useRealTimers();
      vi.unstubAllGlobals();
    },
  };
  bridge.send({ type: "settings", settings: settings({ mode: "pro", project: "one" }) });
  bridge.host("ready");
  await open("app.state").answer(state(5, first));
  stops.push(...parts.map((part) => PARTS[part]()));
  await settle();
  return window;
}

export const page = (
  seq: number,
  events: AppEvent[],
  more = false,
): AppMethods["app.events"]["result"] => ({ seq, events, more });

/** An event `minutes` after noon. */
export const happened = (
  id: number,
  kind: AppEvent["kind"],
  minutes: number,
  more: Partial<AppEvent> = {},
): AppEvent => made(id, kind, NOON + minutes * MINUTE, more);
