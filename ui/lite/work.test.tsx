// @vitest-environment jsdom
// What Lite reads from the host. A conversation without a plan (docs/desktop.md 8.7): what the person
// asked for stands on the map as soon as the host has read it, also when nothing else of the
// conversation changed. A plan without a step that counts (8.3) is not finished.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEvent } from "../../shared/app.ts";
import type { Plan } from "../../shared/plan.ts";
import { setLanguage } from "../l10n/index.ts";
import { startData } from "../state/data.ts";
import { listen } from "../state/events.ts";
import { forgetLoaded } from "../state/loaded.ts";
import { useShell } from "../state/shell.ts";
import {
  call,
  fakeBridge,
  plan,
  project,
  settings,
  settle,
  state,
  step,
  type FakeBridge,
} from "../state/testing.ts";
import { useView } from "../state/view.ts";
import Lite from "./index.tsx";

const event = (id: number, kind: AppEvent["kind"], text: string, prompt: number): AppEvent => ({
  ...{ id, at: id, until: null, call: "codex/c", subagent: null, kind, ok: null, step: null },
  actor: { kind: "agent" } as unknown as AppEvent["actor"],
  text: { code: "event.line", args: { text }, text },
  ...{ files: [], lines: null, tests: null, created: [], deleted: [], prompt },
});

let bridge: FakeBridge;
let seq: number;
let events: AppEvent[];
let refused: boolean;
let shown: Plan | null;
let stops: (() => void)[] = [];

/** Answers all that is asked, and what is asked after that. */
async function answer(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i++) {
      await settle();
      for (const asked of bridge.open()) {
        const kinds = asked.params.kinds as string[] | undefined;
        if (asked.method === "app.state")
          await asked.answer({
            ...state(seq, { projects: [project("one")], calls: [call("codex/c")] }),
            plan: shown,
          });
        else if (refused) await asked.refuse("internal", "The records are locked.");
        else await asked.answer({ seq, events: events.filter((one) => kinds!.includes(one.kind)) });
      }
    }
  });
}
async function news(...more: AppEvent[]): Promise<void> {
  seq += 1;
  events = [...events, ...more];
  act(() => bridge.send({ type: "news", seq }));
  await answer();
}
const blocks = () => [...document.querySelectorAll("[data-block]")].map((one) => one.textContent);

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1440);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(861);
  setLanguage("en");
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  forgetLoaded();
  [seq, events, refused, shown] = [1, [], false, null];
  bridge = fakeBridge();
  window.lemonade = bridge;
  stops = [startData(), listen()];
  render(<Lite />);
});
afterEach(() => {
  cleanup();
  stops.forEach((stop) => stop());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const begin = async () => {
  act(() => {
    bridge.send({ type: "settings", settings: settings({ project: "one" }) });
    bridge.host("ready");
  });
  await answer();
};

it("an instruction is drawn when the host has read it, with what is done for it", async () => {
  await begin();
  expect(document.querySelector("h1")!.nextElementSibling!.textContent).toBe("No plan");
  expect(blocks()).toEqual([]);
  // The conversation works since before: nothing of its state changes any more.
  await news(event(1, "prompt", "Build a cart", 1));
  expect(blocks()).toHaveLength(1);
  expect(blocks()[0]).toContain("Build a cart");
  await news(event(2, "read", "src/cart.ts", 1));
  expect(blocks()[0]).toContain("Reading files");
  expect(blocks()[0]).not.toContain("cart.ts");
  await news(event(3, "edit", "src/cart.ts", 1), event(4, "message", "Now the tests", 1));
  expect(blocks()[0]).toContain("Changing files");
});

it("a refusal is said, and asked again by the person", async () => {
  refused = true;
  await begin();
  const again = () => document.querySelector<HTMLButtonElement>(".ui-none button");
  const alert = () => document.querySelector('[role="alert"]');
  expect(again()!.parentElement!.textContent).toContain("The records are locked.");
  // Nobody pressed for the first answer. A press that is refused again is an alert (15.4).
  expect(alert()).toBeNull();
  act(() => again()!.click());
  await answer();
  expect(alert()!.textContent).toContain("The records are locked.");
  refused = false;
  events = [event(1, "prompt", "Build a cart", 1)];
  act(() => again()!.click());
  await answer();
  expect(alert()).toBeNull();
  expect(again()).toBeNull();
  expect(blocks()).toHaveLength(1);
});

it("an agent that works on is said beside a finished plan, and not beside one without steps", async () => {
  const header = () => document.querySelector("h1")!.parentElement!.textContent;
  const made = (state: Plan["state"], steps: Plan["steps"]) =>
    plan("Export dates", steps, {
      ...{ state, seq },
      percent: {
        ...{ value: state === "done" && steps[0]!.state === "done" ? 100 : 0, done: 0, was: null },
        ...{ total: steps[0]!.state === "dropped" ? 0 : 1, estimate: false },
      },
    });
  shown = made("done", [step("a", { state: "done", part: 1 })]);
  await begin();
  expect(header()).toContain("100%");
  expect(header()).toContain("Still at work: Codex");
  // Its last step was dropped: nothing says that the work was finished. An older host said `done`.
  for (const state of ["active", "done"] as const) {
    shown = made(state, [step("a", { state: "dropped" })]);
    await news();
    expect(header()).toContain("No steps left");
    expect(header()).not.toContain("Still at work");
  }
});
