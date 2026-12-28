// @vitest-environment jsdom
// A hand that drags the line of time asks for one picture in each frame (docs/desktop.md chapter 17).
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchHands } from "./hands.ts";

const box = document.createElement("div");
box.innerHTML = "<div data-axis></div><div data-line></div>";
box.setPointerCapture = () => {};
const [axis, line] = box.children as unknown as [HTMLElement, HTMLElement];

const lines: number[] = [];
let stop = () => {};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  lines.length = 0;
  stop = watchHands(box, () => 0, {
    ...{ pan: () => {}, zoom: () => {}, lineAt: () => 100 },
    line: (x) => lines.push(x),
  });
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

const hand = (type: string, clientX: number, on: HTMLElement = box) =>
  on.dispatchEvent(
    new PointerEvent(type, { clientX, pointerId: 1, isPrimary: true, button: 0, bubbles: true }),
  );

it("a mouse that reports many places between two frames moves the line once, to the last of them", () => {
  hand("pointerdown", 103, line);
  for (const x of [110, 120, 130]) hand("pointermove", x);
  expect(lines).toEqual([]);
  vi.advanceTimersToNextFrame();
  // The line keeps the 3 pixels it was taken beside.
  expect(lines).toEqual([127]);
  hand("pointermove", 140);
  vi.advanceTimersToNextFrame();
  vi.advanceTimersToNextFrame();
  expect(lines).toEqual([127, 137]);
});

it("the line is where it was let go, also before the next frame", () => {
  hand("pointerdown", 50, axis);
  expect(lines).toEqual([50]);
  hand("pointermove", 70);
  hand("pointermove", 90);
  hand("pointerup", 90);
  expect(lines).toEqual([50, 90]);
  vi.advanceTimersToNextFrame();
  expect(lines).toEqual([50, 90]);
});

it("a page that goes away takes the last movement with it", () => {
  hand("pointerdown", 100, line);
  hand("pointermove", 120);
  stop();
  vi.advanceTimersToNextFrame();
  expect(lines).toEqual([]);
});
