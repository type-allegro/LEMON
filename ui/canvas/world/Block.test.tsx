// @vitest-environment jsdom
// A block of a step as a person and a reader meet it (docs/canvas-timeline.md section 12).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { min, nas } from "../../scene/testing.ts";
import { clockTime } from "../../kit/time.ts";
import { EndBlock, StepBlock, type StepBlockProps } from "./Block.tsx";
import type { Goal } from "./goal.ts";

afterEach(cleanup);
const box = { x: 0, y: 0, w: 220, h: 76 };
const PLAIN: StepBlockProps = {
  ...{ id: "a", name: "Read the dates", look: "doing", box, agents: ["codex"], line: "reading" },
  ...{
    undone: null,
    limit: null,
    part: 0.4,
    number: null,
    waited: null,
    conflict: null,
    preview: null,
  },
  ...{ isNew: false, isChosen: false, isHeld: false, isAway: false, onPress: () => {} },
  place: null,
};
const show = (more: Partial<StepBlockProps> = {}) => {
  render(<StepBlock {...PLAIN} {...more} />);
  return screen.getByRole("button");
};

describe("a block", () => {
  it("has the name of its step, its state and who works on it", () => {
    expect(show().textContent).toContain("Read the dates");
    expect(screen.getByRole("img", { name: "In progress" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Codex" })).toBeTruthy();
  });

  it("says that its conversation is at a usage limit, and nothing runs around it then", () => {
    const beam = () => document.querySelectorAll(".cv-beam").length;
    show();
    expect(beam()).toBe(1);
    cleanup();
    show({ limit: 1, line: "Usage limit reached" });
    expect(screen.getByRole("img", { name: "Usage limit reached" })).toBeTruthy();
    expect(screen.queryByRole("img", { name: "In progress" })).toBeNull();
    expect(beam()).toBe(0);
  });

  it("is pressed by a click, Enter and the space bar, and by no other key", () => {
    const onPress = vi.fn();
    const block = show({ onPress });
    fireEvent.click(block);
    fireEvent.keyDown(block, { key: "Enter" });
    fireEvent.keyDown(block, { key: " " });
    fireEvent.keyDown(block, { key: "a" });
    expect(onPress.mock.calls).toEqual([["a"], ["a"], ["a"]]);
  });

  it("says that it is chosen, and is marked while a request holds it", () => {
    const block = show({ isChosen: true, isHeld: true, isNew: true });
    expect(block.getAttribute("aria-expanded")).toBe("true");
    expect([...block.classList]).toEqual(
      expect.arrayContaining(["cv-chosen", "cv-held", "cv-new"]),
    );
  });

  it("says which request it waits for and for how long", () => {
    const block = show({ look: "waiting", number: 2, waited: 0 });
    expect(screen.getByRole("img", { name: "Request 2" })).toBeTruthy();
    expect(block.textContent).toContain("Waiting, just now");
  });

  it("says that it was dropped, and never that a dropped one is new", () => {
    const block = show({ look: "dropped", isNew: true, line: null });
    expect(block.textContent).toContain("Removed");
    expect(block.classList.contains("cv-new")).toBe(false);
  });

  it("says that an undo set it back, with all of it at the pointer where a part has room", () => {
    const undone = Date.UTC(2026, 0, 5, 3, 4);
    const block = show({ look: "todo", undone, line: "Undone", agents: ["codex"] });
    expect(screen.getByRole("img", { name: "Undone, to do again" })).toBeTruthy();
    expect([...block.classList]).toEqual(expect.arrayContaining(["cv-todo", "cv-undone"]));
    expect(screen.getByText("Undone").dataset["tip"]).toMatch(/^Undone \d\d:\d\d, to do again$/);
    // Nobody works on it.
    expect(screen.queryByRole("img", { name: "Codex" })).toBeNull();
    cleanup();
    const plain = show({ look: "todo", line: null });
    expect(screen.getByRole("img", { name: "To do" })).toBeTruthy();
    expect(plain.classList.contains("cv-undone")).toBe(false);
  });

  it("names the paired computer its conversation is on, and nothing for one of this computer", () => {
    show();
    expect(document.querySelector(".where")).toBeNull();
    cleanup();
    const block = show({ place: nas() });
    expect(block.querySelector(".cv-line .where")!.textContent).toBe("nas");
    expect(block.classList.contains("kit-of-codex")).toBe(true);
    cleanup();
    // The marks of two answers stand beside each: there it goes with how long the step waits.
    const conflict = { input: "a", answers: [{ side: "a", agents: [], answer: "1" }] };
    const asked = show({ look: "waiting", line: null, conflict, waited: 3, place: nas() });
    expect(asked.querySelectorAll(".where")).toHaveLength(1);
    expect(asked.querySelector(".cv-waited .where")!.textContent).toBe("nas");
  });

  it("has no colour and stands still while that computer is away, and still opens its step", () => {
    const preview = { kind: "lines" as const, lines: [{ text: "a", isGone: false }] };
    const onPress = vi.fn();
    const block = show({ preview, onPress, place: nas(30) });
    expect(block.classList.contains("cv-mute")).toBe(true);
    expect(block.className).not.toContain("kit-of-");
    expect(document.querySelectorAll(".cv-beam, .cv-caret")).toHaveLength(0);
    expect(block.querySelector(".where")!.getAttribute("data-tip")).toContain(clockTime(min(30)));
    fireEvent.click(block);
    expect(onPress).toHaveBeenCalledWith("a");
  });

  it("stands still while the host is away", () => {
    const preview = { kind: "lines" as const, lines: [{ text: "a", isGone: false }] };
    const moving = () => document.querySelectorAll(".cv-beam, .cv-caret").length;
    show({ preview });
    expect(moving()).toBe(2);
    cleanup();
    show({ preview, isAway: true });
    expect(moving()).toBe(0);
  });
});

describe("the block of the end", () => {
  const goal: Goal = {
    ...{ look: "waiting", line: "ready", isEstimate: false, isApplied: false },
    request: { id: "run", number: 1 },
    place: null,
  };

  it("opens what its request asks, and is no button without one", () => {
    const onOpen = vi.fn();
    render(<EndBlock name="app" goal={goal} box={box} onOpen={onOpen} />);
    fireEvent.keyDown(screen.getByRole("button"), { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith("run");
    cleanup();
    render(<EndBlock name="app" goal={{ ...goal, request: null }} box={box} onOpen={onOpen} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the paired computer its result is on, and cannot be pressed while that is away", () => {
    const onOpen = vi.fn();
    render(<EndBlock name="app" goal={{ ...goal, place: nas() }} box={box} onOpen={onOpen} />);
    expect(screen.getByRole("button").querySelector(".where")!.textContent).toBe("nas");
    cleanup();
    render(<EndBlock name="app" goal={{ ...goal, place: nas(5) }} box={box} onOpen={onOpen} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.querySelector(".cv-end")!.classList.contains("cv-mute")).toBe(true);
  });
});
