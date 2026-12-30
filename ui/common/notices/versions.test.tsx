// @vitest-environment jsdom
// `End it` at an older host that was asked to end and stays (docs/desktop.md section 14.3).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Action, HostState, Reply } from "../../../shared/bridge.ts";
import { useProblem } from "../../state/problem.ts";
import { useShell } from "../../state/shell.ts";
import { fakeBridge } from "../../state/testing.ts";
import { misfitOf, Versions } from "./Versions.tsx";

const older = (code?: string): HostState => ({
  ...{ state: "failed", reason: "olderHost", version: "0.0.9" },
  ...(code && { why: { code, args: { process: "lemonade-host serve" }, text: "" } }),
});
const LEFT = older("versions.older.stays");

let answers: Partial<Record<Action["do"], Reply>>;
let acted: Action["do"][];
beforeEach(() => {
  // What jsdom lacks and a dialog that closes asks for.
  Element.prototype.checkVisibility = () => true;
  acted = [];
  answers = {
    olderHost: { ok: true, result: { version: "0.0.9", process: 4120, running: 2 } },
    endHost: { ok: true, result: null },
  };
  window.lemonade = {
    ...fakeBridge(),
    act: (action) => {
      if (action.do !== "about") acted.push(action.do);
      return Promise.resolve(answers[action.do] ?? { ok: true, result: null });
    },
  };
  useProblem.setState({ problem: null });
});
afterEach(cleanup);

/** As in the window: the card is there as long as the versions do not fit. */
function Window() {
  const host = useShell(misfitOf);
  return host && <Versions host={host} />;
}
const open = async (host: HostState) => {
  useShell.setState({ host });
  render(<Window />);
  await act(async () => {});
};
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const no = (message: string): Reply => ({
  ok: false,
  error: { kind: "internal", message, code: null },
});

it("stands only where the older one was asked to end", async () => {
  await open(older());
  expect(screen.queryByRole("button", { name: "End it" })).toBeNull();
  cleanup();
  await open(LEFT);
  expect(screen.getByRole("button", { name: "End it" })).toBeTruthy();
});

it("asks once, with the process and what ends with it, and Cancel ends nothing", async () => {
  await open(LEFT);
  await press("End it");
  const question = screen.getByRole("dialog", { name: "End the older LEMON?" });
  expect(question.textContent).toContain("LEMON 0.0.9, process 4120");
  expect(question.textContent).toContain("2 tasks that were started in the app still run there.");
  await press("Cancel");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(acted).toEqual(["olderHost"]);
});

it("says what it knows of the work, also that it knows nothing", async () => {
  await open(LEFT);
  for (const [running, words] of [
    [0, "No task that was started in the app runs there."],
    [1, "One task that was started in the app still runs there."],
    [null, "It does not say whether tasks"],
  ] as const) {
    answers.olderHost = { ok: true, result: { version: "", process: 7, running } };
    await press("End it");
    const { textContent } = screen.getByRole("dialog");
    expect(textContent).toContain("LEMON, process 7");
    expect(textContent).toContain(words);
    await press("Cancel");
  }
});

it("ends it at the second press, and the window goes on", async () => {
  await open(LEFT);
  await press("End it");
  await press("End it");
  expect(acted).toEqual(["olderHost", "endHost"]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(useProblem.getState().problem).toBeNull();
});

it("says in the question why it stays, and lets the person try again", async () => {
  await open(LEFT);
  await press("End it");
  answers.endHost = no("The system did not end process 4120.");
  await press("End it");
  expect(screen.getByRole("dialog").textContent).toContain("The system did not end process 4120.");
  expect(useProblem.getState().problem).toBeNull();
});

it("says below the title bar what was not ended when the window went on", async () => {
  await open(LEFT);
  await press("End it");
  answers.endHost = no("It had ended already.");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "End it" }));
    // The state comes before the answer.
    useShell.setState({ host: { state: "starting" } });
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(useProblem.getState().problem?.message).toBe("It had ended already.");
});

it("says in the card when the process is not found", async () => {
  answers.olderHost = no("LEMON did not find the process.");
  await open(LEFT);
  await press("End it");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe("LEMON did not find the process.");
});
