// @vitest-environment jsdom
// The two groups of a row of buttons that wraps (docs/extension.md section 6.10; design audit 8,
// P2-24). Which rows use them: session/narrowLooks, runs/page and changes/list tests.
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ButtonGroups } from "./ButtonGroups";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const groups = (root: Element) =>
  Array.from(root.querySelectorAll(".lm-together"), (group) =>
    Array.from(group.children, (child) => child.textContent),
  );

it("keeps the last buttons together, counts what is drawn, and leaves no empty group", () => {
  const warned = vi.spyOn(console, "error").mockImplementation(() => {});
  const show = (names: string[], last?: number) => {
    const { container, unmount } = render(
      <ButtonGroups last={last}>
        {null}
        {names.slice(0, 2).map((name) => (
          <button key={name}>{name}</button>
        ))}
        {false}
        <>
          {names.slice(2).map((name) => (
            <button key={name}>{name}</button>
          ))}
        </>
      </ButtonGroups>,
    );
    const found = groups(container);
    unmount();
    return found;
  };
  expect(show([])).toEqual([]);
  expect(show(["a"])).toEqual([["a"]]);
  expect(show(["a", "b"])).toEqual([["a", "b"]]);
  expect(show(["a", "b", "c"])).toEqual([["a"], ["b", "c"]]);
  expect(show(["a", "b", "c", "d"])).toEqual([
    ["a", "b"],
    ["c", "d"],
  ]);
  expect(show(["a", "b", "c", "d"], 3)).toEqual([["a"], ["b", "c", "d"]]);
  // Each child keeps a key of its own.
  expect(warned).not.toHaveBeenCalled();
});

it("keeps the button that has the focus while its words change", () => {
  const row = (word: string) => (
    <ButtonGroups>
      <button>Follow</button>
      <>
        <button>{word}</button>
        <button>Stop</button>
      </>
    </ButtonGroups>
  );
  const { container, rerender } = render(row("Pause"));
  const button = container.querySelectorAll("button")[1]!;
  button.focus();
  rerender(row("Continue"));
  expect(document.activeElement).toBe(button);
  expect(button.textContent).toBe("Continue");
});
