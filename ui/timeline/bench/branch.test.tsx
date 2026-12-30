// @vitest-environment jsdom
// The branch that was made from an earlier moment (docs/inside.md section 8): what is said of it, what is
// kept of it, and the task that begins there.
import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHost } from "../../git/testing.ts";
import { setLanguage } from "../../l10n/index.ts";
import { usePro } from "../../pro/state.ts";
import { placeAt } from "../../state/far.ts";
import { useShell } from "../../state/shell.ts";
import { NAS, openPaired, there } from "../../where/testing.ts";
import { Branch, useBranch, type Made } from "./Branch.tsx";

const host = useHost();
const MADE: Made = { branch: "lemon/20260304-1419", commit: "7d02f4c", files: 3 };
const ASKED = { project: "one", preview: "undo-1", digest: "d-1" };
/** jsdom draws nothing, so nothing in it can come into view. */
const bring = vi.fn();

beforeEach(() => {
  setLanguage("en");
  bring.mockReset();
  Element.prototype.scrollIntoView = bring;
  usePro.setState(usePro.getInitialState(), true);
});
afterEach(() => setLanguage("en"));

it("has the name of the host, how many files differ, and that the folder is as it was", () => {
  const { container, rerender } = render(<Branch made={MADE} isNew={false} />);
  expect(container.querySelector("code")!.textContent).toBe(MADE.branch);
  expect(container.querySelector("p")!.textContent).toBe(
    "It differs from the folder in 3 files. The folder is as it was.",
  );
  rerender(<Branch made={{ ...MADE, files: 1 }} isNew={false} />);
  expect(container.querySelector("p")!.textContent).toMatch(/ in 1 file\. /);
  setLanguage("ko");
  rerender(<Branch made={{ ...MADE, files: 2 }} isNew={false} />);
  expect(container.querySelector("p")!.textContent).toBe(
    "파일 2개가 폴더와 다릅니다. 폴더는 그대로입니다.",
  );
});

it("comes into view when it was just made, and not when the person comes back to its moment", () => {
  const { rerender } = render(<Branch made={MADE} isNew={false} />);
  expect(bring).not.toHaveBeenCalled();
  rerender(<Branch made={MADE} isNew />);
  expect(bring).toHaveBeenCalledTimes(1);
});

it("opens the window of a new task with its branch, and does not while the host is away", () => {
  render(<Branch made={MADE} isNew={false} />);
  const start = screen.getByRole("button", { name: "Start a task here" });
  act(() => useShell.setState({ host: { state: "away" } }));
  act(() => start.click());
  expect(usePro.getState().dialog).toBeNull();
  act(() => useShell.setState({ host: { state: "ready", version: "1" } }));
  act(() => start.click());
  expect(usePro.getState().dialog).toEqual({ kind: "task", base: MADE.branch });
});

it("is kept for its moment and its project alone", async () => {
  const at = (moment: number, project = "one") => renderHook(() => useBranch(project, moment));
  const first = at(5);
  act(() => void first.result.current.press(ASKED));
  expect(first.result.current.busy).toBe(true);
  expect(at(6).result.current.busy).toBe(false);
  await host.answer("branch.at", MADE);
  first.unmount();
  expect(at(5).result.current.answer).toEqual(MADE);
  expect(at(6).result.current.answer).toBeNull();
  expect(at(5, "two").result.current.answer).toBeNull();
  expect(host.sent("branch.at")).toEqual([ASKED]);
});

describe("in the folder of a paired computer (docs/canvas-timeline.md section 15.5)", () => {
  const place = { ...placeAt(NAS.ref, "far-one"), name: "nas" };

  it("says where work on it begins, in the place of the button that begins it here", () => {
    const { container, rerender } = render(<Branch made={MADE} isNew={false} place={place} />);
    const lines = () => [...container.querySelectorAll("p")].map((one) => one.textContent);
    expect(container.querySelector("code")!.textContent).toBe(MADE.branch);
    expect(lines()).toEqual([
      "It differs from the folder in 3 files. The folder is as it was.",
      "Work on this branch starts on nas.",
    ]);
    expect(screen.queryByRole("button")).toBeNull();
    setLanguage("ko");
    rerender(<Branch made={{ ...MADE, files: 2 }} isNew={false} place={place} />);
    expect(lines()[1]).toBe("이 브랜치의 작업은 nas에서 시작합니다.");
  });

  it("is asked of that computer, by its own name for the project, and is kept apart from the one here", async () => {
    const window = await openPaired();
    const folder = there("far-one");
    const far = renderHook(() => useBranch(folder, 7));
    const own = renderHook(() => useBranch("one", 7));
    act(() => void far.result.current.press({ ...ASKED, project: folder }));
    const [asked, ...more] = window.bridge.asked.filter(({ method }) => method === "branch.at");
    expect(more).toEqual([]);
    expect(asked!.computer).toBe(NAS.ref);
    expect(asked!.params).toMatchObject({ ...ASKED, project: "far-one" });
    expect([far.result.current.busy, own.result.current.busy]).toEqual([true, false]);
    await act(() => asked!.answer(MADE));
    expect([far.result.current.answer, own.result.current.answer]).toEqual([MADE, null]);
    window.stop();
  });
});
