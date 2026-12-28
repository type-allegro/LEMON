// @vitest-environment jsdom
// Whose whole text the tip shows when the keys are used (docs/desktop.md section 15.4).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startFocus } from "../state/focus.ts";
import { Cut, Tooltips } from "./Tooltip.tsx";

const ROWS = ["first text that is cut", "second", "third text that is cut"];

const List = ({ active }: { active: number }) => (
  <>
    <Tooltips />
    <div role="listbox" tabIndex={0} aria-activedescendant={`row-${active}`}>
      {ROWS.map((text, i) => (
        <p key={text} id={`row-${i}`} role="option" aria-selected={i === active}>
          <Cut>{text}</Cut>
        </p>
      ))}
    </div>
  </>
);

const tip = () => document.querySelector(".ui-tooltip")?.textContent ?? null;
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom lays nothing out: a text that says so is wider than its room.
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.textContent.includes("is cut") ? 200 : 50;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("is that of the row the keys are on, not of the first one that is cut", async () => {
  const { rerender } = render(<List active={1} />);
  const list = screen.getByRole("listbox");
  act(() => list.focus());
  expect(tip()).toBeNull();

  fireEvent.keyDown(list, { key: "ArrowDown" });
  rerender(<List active={2} />);
  // The list moved its rows for the key: the tip still comes.
  fireEvent.scroll(list);
  expect(tip()).toBeNull();
  await wait(500);
  expect(tip()).toBe(ROWS[2]);

  fireEvent.keyDown(list, { key: "ArrowUp" });
  rerender(<List active={1} />);
  expect(tip()).toBeNull();
  await wait(500);
  expect(tip()).toBeNull();
});

it("goes with Escape", async () => {
  render(<List active={0} />);
  const list = screen.getByRole("listbox");
  act(() => list.focus());
  expect(tip()).toBe(ROWS[0]);
  fireEvent.keyDown(list, { key: "Escape" });
  expect(tip()).toBeNull();
});

it("does not come with a focus that only comes back after a press", () => {
  const stop = startFocus();
  render(<List active={0} />);
  const list = screen.getByRole("listbox");
  fireEvent.pointerDown(document.body);
  act(() => list.focus());
  expect(tip()).toBeNull();
  act(() => list.blur());
  fireEvent.keyDown(document.body, { key: "Tab" });
  act(() => list.focus());
  expect(tip()).toBe(ROWS[0]);
  stop();
});
