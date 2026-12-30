// @vitest-environment jsdom
// The commands of a paired computer among those of a step (docs/canvas-timeline.md section 15.2): each
// row names its computer, and what a command wrote is read from the host of that.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEvent } from "../../shared/app.ts";
import { made, min } from "../scene/testing.ts";
import { startData } from "../state/data.ts";
import { listen } from "../state/events.ts";
import { keyOf, placeAt } from "../state/far.ts";
import { forgetLoaded } from "../state/loaded.ts";
import { useShell } from "../state/shell.ts";
import { computer, fakeBridge, type FakeBridge } from "../state/testing.ts";
import { Commands } from "./index.ts";

const NAS = computer("nas", 1);
let bridge: FakeBridge;
let stops: (() => void)[] = [];
const connect = (state: "connected" | "away") =>
  act(() =>
    bridge.send({
      ...{ type: "computers", computers: [{ ...NAS, state }], offer: null },
      self: { computer: "h-00000000000000ff", name: "laptop" },
    }),
  );

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  useShell.setState(useShell.getInitialState(), true);
  forgetLoaded();
  bridge = fakeBridge();
  vi.stubGlobal("lemonade", bridge);
  stops = [startData(), listen()];
  bridge.host("ready");
  connect("connected");
});
afterEach(() => {
  cleanup();
  stops.forEach((stop) => stop());
  vi.unstubAllGlobals();
});

const command = (id: number, minute: number, text: string, more: Partial<AppEvent> = {}) =>
  made(id, "check", min(minute), {
    ...{ until: min(minute + 1), ok: false, step: "a" },
    ...{ text: { code: "event.line", args: { text }, text }, ...more },
  });
/** The same ID on both computers. */
const events = () => [
  command(7, 1, "npm test"),
  command(keyOf(placeAt(NAS.ref, "far-one"), 7), 2, "cargo test"),
];
const show = () => <Commands look="timeline" project="one" events={events()} calls={[]} most={6} />;
const row = (name: RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const asked = () =>
  bridge.asked
    .filter(({ method }) => method === "app.output")
    .map(({ computer, params }) => [computer, params]);
const wrote = (text: string) => ({ command: null, text, before: 0, exit: 1, took: 1_000 });
const answer = (text: string) =>
  act(() =>
    bridge
      .open()
      .find(({ method }) => method === "app.output")!
      .answer(wrote(text)),
  );

it("name their computer, and are read from its host with the ID that it knows", async () => {
  render(show());
  expect(within(row(/cargo test/)).getByText("nas")).toBeTruthy();
  expect(row(/cargo test/).getAttribute("aria-label")).toContain("On nas");
  expect(row(/npm test/).querySelector(".where")).toBeNull();
  fireEvent.click(row(/cargo test/));
  expect(asked()).toEqual([[NAS.ref, { project: "far-one", event: 7 }]]);
  await answer("from nas");
  fireEvent.click(row(/npm test/));
  expect(asked()[1]).toEqual([null, { project: "one", event: 7 }]);
  await answer("from here");
  expect(screen.getAllByRole("group").map((box) => box.textContent)).toEqual([
    "from nas",
    "from here",
  ]);
});

it("keep what was read while it is away, cannot be pressed, and are read again after that", async () => {
  render(show());
  fireEvent.click(row(/cargo test/));
  await answer("so far");
  connect("away");
  expect(row(/cargo test/).disabled).toBe(true);
  expect(row(/npm test/).disabled).toBe(false);
  expect(screen.getByRole("group").textContent).toBe("so far");
  expect(asked()).toHaveLength(1);
  connect("connected");
  expect(row(/cargo test/).disabled).toBe(false);
  expect(asked()).toHaveLength(2);
  await answer("so far, and more");
  expect(screen.getByRole("group").textContent).toBe("so far, and more");
});

it("say when one was running last, and not that it still runs, while its computer is away", async () => {
  const id = keyOf(placeAt(NAS.ref, "far-one"), 9);
  const going = [command(id, 3, "cargo bench", { until: null, ok: null })];
  render(<Commands look="canvas" project="one" events={going} calls={[]} most={3} />);
  expect(row(/cargo bench/).getAttribute("aria-label")).toContain("Running,");
  fireEvent.click(row(/cargo bench/));
  await act(() =>
    bridge
      .open()
      .find(({ method }) => method === "app.output")!
      .answer({ command: null, text: "so far", before: 0, exit: null, took: null }),
  );
  expect(screen.getByRole("status").textContent).toBe("Still running");
  connect("away");
  expect(row(/cargo bench/).getAttribute("aria-label")).toMatch(/Running at \d\d:\d\d,/);
  expect(screen.getByRole("status").textContent).toMatch(/^Running at \d\d:\d\d$/);
});
