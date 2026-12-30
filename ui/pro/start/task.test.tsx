// @vitest-environment jsdom
// The window of a new task that was opened with more than a file: the branch its copy begins at, and the
// words of its field (docs/inside.md sections 8 and 9.1).
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useHost } from "../../git/testing.ts";
import { setLanguage } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { project, state } from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import { openDialog, usePro, type Dialog } from "../state.ts";
import { NewTask } from "./task.tsx";

const host = useHost();
const BASE = "lemon/20260304-1419";
const WORDS = "Bring the branch csv together with main.\nBoth changed src/csv.ts.";

beforeEach(() => {
  setLanguage("en");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom draws nothing: what is in the page is taken as seen.
  Element.prototype.checkVisibility = () => true;
  useData.setState(state(1, { projects: [project("one")] }));
  useView.setState({ ...useView.getInitialState(), project: "one" }, true);
  usePro.setState(usePro.getInitialState(), true);
});

/** The screens draw the window while the dialog of the state is one of a task. */
function Shown() {
  const dialog = usePro((pro) => pro.dialog);
  return dialog?.kind === "task" ? <NewTask file={dialog.file} agent={dialog.agent} /> : null;
}
async function open(more: Partial<Extract<Dialog, { kind: "task" }>> = {}) {
  act(() => openDialog({ kind: "task", ...more }));
  await host.answer("coderun.ready", { ready: true });
}
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox");
const write = (text: string) => fireEvent.change(field(), { target: { value: text } });
const press = (name: string) => act(() => screen.getByRole("button", { name }).click());
const folder = () => screen.getByRole<HTMLInputElement>("radio", { name: "This folder" });

it("says at which branch the copy begins, and sends it", async () => {
  render(<Shown />);
  await open({ base: BASE });
  expect(screen.getByText("Starts at")).toBeTruthy();
  expect(screen.getByText(BASE).localName).toBe("code");
  // An agent in the folder would begin at the folder.
  expect(folder().disabled).toBe(true);
  write("Read limits");
  press("Start");
  expect(host.sent("coderun.start")).toEqual([
    {
      ...{ workspace: "one", task: "Read limits", title: "Read limits", base: BASE },
      ...{ agents: [{ tool: "claude-code" }], command: expect.any(String) },
    },
  ]);
});

it("goes back to the folder as it is, with the words and the focus in the field", async () => {
  render(<Shown />);
  await open({ base: BASE });
  write("Read limits");
  press("Use the folder as it is");
  expect(screen.queryByText("Starts at")).toBeNull();
  expect(folder().disabled).toBe(false);
  expect(field().value).toBe("Read limits");
  expect(document.activeElement).toBe(field());
  press("Start");
  expect(host.sent("coderun.start")[0]).not.toHaveProperty("base");
});

it("says nothing of a branch without one", async () => {
  render(<Shown />);
  await open();
  expect(screen.queryByText("Starts at")).toBeNull();
  expect(folder().disabled).toBe(false);
});

it("has the words it was opened with, which the person changes and sends", async () => {
  render(<Shown />);
  await open({ words: WORDS });
  expect(field().value).toBe(WORDS);
  write(`${WORDS}\nKeep both dates.`);
  press("Start");
  expect(host.sent("coderun.start")[0]!.task).toBe(`${WORDS}\nKeep both dates.`);
});

it("keeps what was typed for another task apart from such words", async () => {
  render(<Shown />);
  await open();
  write("Sort the list");
  press("Cancel");
  await open({ words: WORDS });
  expect(field().value).toBe(WORDS);
  write("Take the dates of main.");
  press("Cancel");
  await open();
  expect(field().value).toBe("Sort the list");
  press("Cancel");
  // What was made of the words is there when the same ones come again.
  await open({ words: WORDS });
  expect(field().value).toBe("Take the dates of main.");
});
