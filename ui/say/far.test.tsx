// @vitest-environment jsdom
// A conversation of a paired computer in the parts of a message (docs/inside.md sections 3 and 9.3): what
// is pressed reaches its own host, and nothing can be pressed while its computer is away.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Call } from "../../shared/app.ts";
import { setLanguage } from "../l10n/index.ts";
import { useData } from "../state/data.ts";
import { PRESS_MS } from "../state/decide.ts";
import { call } from "../state/testing.ts";
import { NAS, openPaired, there, type Paired } from "../where/testing.ts";
import { Composer, Controls, Marks } from "./index.ts";

const AWAY = /^nas is not connected now\. This is what it had at \d\d:\d\d\.$/;
let paired: Paired;
// One clock for the whole file: the store remembers the last press from one test to the next.
beforeAll(() => vi.useFakeTimers({ toFake: ["performance"] }));
afterAll(() => vi.useRealTimers());
/** The next press is no second one of a double click. */
const later = () => vi.advanceTimersByTime(PRESS_MS + 1);
beforeEach(async () => {
  later();
  setLanguage("en");
  paired = await openPaired({
    own: { calls: [call("claude-code/1", { agent: "claude-code" })] },
    far: {
      calls: [
        call("claude-code/2", { project: "far-one", agent: "claude-code", session: 21 }),
        call("codex/3", {
          ...{ project: "far-one", session: 22, state: "ended", ended: { at: 5, how: "closed" } },
          reach: { by: "none", send: "takes", why: null, hold: null },
        }),
      ],
    },
  });
});
afterEach(() => {
  cleanup();
  paired.stop();
});

const one = (id: string): Call => useData.getState().calls.find((call) => call.id === id)!;
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox");
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const asked = () => {
  const { method, computer, params } = paired.bridge.asked.findLast(
    (one) => one.method !== "app.state",
  )!;
  return [method, computer, params["session"]];
};

it("names its computer behind the agent, and nothing for one of this computer", () => {
  const own = render(<Marks call={one("claude-code/1")} />).container;
  expect(own.innerHTML).toBe("");
  const far = render(<Marks call={one(there("claude-code/2"))} />).container;
  expect(far.querySelector(".where")!.textContent).toBe("nas");
});

it("sends words, a pause and a new turn to the host of its computer", () => {
  const working = one(there("claude-code/2"));
  render(<Composer call={working} look="canvas" end={<Controls call={working} look="canvas" />} />);
  fireEvent.change(field(), { target: { value: "Use fixtures" } });
  fireEvent.click(button(/^Send/));
  expect(asked()).toEqual(["session.send", NAS.ref, 21]);
  later();
  fireEvent.click(button("Pause"));
  expect(asked()).toEqual(["session.pause", NAS.ref, 21]);
  cleanup();
  render(<Controls call={one(there("codex/3"))} look="timeline" />);
  later();
  fireEvent.click(button("Go on here"));
  expect(asked()).toEqual(["session.resume", NAS.ref, 22]);
});

it("is off while its computer is away, with the words that were typed, and live again without a press", async () => {
  const working = one(there("claude-code/2"));
  render(<Composer call={working} look="canvas" end={<Controls call={working} look="canvas" />} />);
  act(() => field().focus());
  fireEvent.change(field(), { target: { value: "Use fixtures" } });
  await paired.leave();
  const before = paired.bridge.asked.length;
  expect(screen.getByText(AWAY)).toBeTruthy();
  expect([button(/^Send/), button("Pause"), button("Stop")].every(({ disabled }) => disabled)).toBe(
    true,
  );
  // The caret stays where it is: a computer can be away for a moment only.
  expect(document.activeElement).toBe(field());
  expect([field().readOnly, field().value]).toEqual([true, "Use fixtures"]);
  fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true });
  expect(paired.bridge.asked.length).toBe(before);
  await paired.leave(false);
  expect(screen.queryByText(AWAY)).toBeNull();
  later();
  expect(field().readOnly).toBe(false);
  fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true });
  expect(asked()).toEqual(["session.send", NAS.ref, 21]);
});

it("leaves a conversation of this computer as it was while the other one is away", async () => {
  await paired.leave();
  const own = one("claude-code/1");
  render(<Composer call={own} look="canvas" end={<Controls call={own} look="canvas" />} />);
  expect(screen.queryByText(AWAY)).toBeNull();
  expect(button("Pause").disabled).toBe(false);
  expect(field().readOnly).toBe(false);
});
