// @vitest-environment jsdom
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Session } from "../../src/shared/journal";
import type { Process, ToolsChoice } from "../../src/shared/session";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

afterEach(() => {
  vi.restoreAllMocks();
});

it.each(["idle", "running", "paused", "ended"] as const)(
  "W10 sends a single message when %s",
  (status) => {
    const state = windowFixture();
    state.selected = {
      ...state.selected!,
      session: { ...state.selected!.session, state: status },
      approvals: [],
    };
    const page = mountSession(state);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Add one test" } });
    page.key("send");
    expect(page.posted).toContainEqual({
      type: "send",
      request: expect.any(String),
      host: "local",
      session: 1,
      text: "Add one test",
    });
  },
);

it("W10 starts the chosen tool and model with current permissions", () => {
  const view = mountSession(windowFixture());
  view.key("newTask");
  // One tool and model picker (section 6.5): `Codex gpt-5.5-codex`.
  const picker = screen.getByRole("combobox", { name: "Agent and model" });
  expect(Array.from(picker.querySelectorAll("option")).map((option) => option.textContent)).toEqual(
    ["Claude Code", "Claude Code claude-sonnet-5", "Codex", "Codex gpt-5.5-codex"],
  );
  fireEvent.change(picker, { target: { value: "codex\ngpt-5.5-codex" } });
  expect(picker.parentElement?.textContent).toContain("Codexgpt-5.5-codex");
  // This folder; Isolated Run opens the New Run form instead (runForm.test.tsx).
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Add one test" } });
  view.key("send");
  expect(view.posted).toContainEqual({
    type: "start",
    request: expect.any(String),
    host: "local",
    workspace: "expense-cli",
    mode: "direct",
    tool: "codex",
    model: "gpt-5.5-codex",
    prompt: "Add one test",
    tools: { edit: "allow", bash: "ask", web: "ask" },
  });
  // The started session is selected next: the composer turns to its message mode.
  expect(screen.getByRole("radio", { name: /^Message/ }).getAttribute("aria-checked")).toBe("true");
});

it("Message and New task are a radio group: one tab stop, the arrow keys move and choose", () => {
  mountSession(windowFixture());
  const group = screen.getByRole("radiogroup", { name: "Send as" });
  const [message, task] = within(group).getAllByRole("radio");
  expect(screen.queryByRole("tab")).toBeNull();
  expect(message!.getAttribute("aria-checked")).toBe("true");
  expect(task!.getAttribute("aria-checked")).toBe("false");
  expect([message!.tabIndex, task!.tabIndex]).toEqual([0, -1]);

  message!.focus();
  fireEvent.keyDown(message!, { key: "ArrowRight" });
  expect(document.activeElement).toBe(task);
  expect(task!.getAttribute("aria-checked")).toBe("true");
  expect(message!.getAttribute("aria-checked")).toBe("false");
  expect([message!.tabIndex, task!.tabIndex]).toEqual([-1, 0]);

  // This folder | Isolated Run is a second group; a disabled choice is skipped by the arrows.
  const place = screen.getByRole("radiogroup", { name: "Where the task runs" });
  const [folder, isolated] = within(place).getAllByRole("radio");
  expect(folder!.getAttribute("aria-checked")).toBe("true");
  folder!.focus();
  fireEvent.keyDown(folder!, { key: "ArrowRight" });
  expect(document.activeElement).toBe(isolated);
  expect(isolated!.getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(isolated!, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(folder);
  expect(folder!.getAttribute("aria-checked")).toBe("true");
});

it("W10 a new task without a chosen model starts the agent's own default", () => {
  const view = mountSession(windowFixture("empty"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Add one test" } });
  view.key("send");
  expect(view.posted).toContainEqual({
    type: "start",
    request: expect.any(String),
    host: "local",
    workspace: "expense-cli",
    mode: "direct",
    tool: "claude-code",
    prompt: "Add one test",
    tools: { edit: "allow", bash: "ask", web: "ask" },
  });
});

it("writes the Korean particle that follows the tool's name (section 6.13)", () => {
  const state = windowFixture();
  state.selected = null;
  const page = mountSession(state);
  page.language("ko");
  fireEvent.click(screen.getByRole("radio", { name: /격리 실행/ }));
  expect(screen.getByText(/^격리 실행: Claude Code가 별도 작업 트리에서/)).toBeTruthy();
});

/** The selected session of the fixture, driven with `tools`, or of `control`. */
function withProcess(tools: ToolsChoice, control: Session["control"] = "driven") {
  const state = windowFixture();
  const process: Process = {
    mode: "direct",
    cwd: "/expense-cli",
    state: "running",
    turn: "1",
    pid: 4242,
    paused: false,
    tools,
    model: "claude-sonnet-5",
    started: 0,
    ended: null,
    exit: null,
    error: null,
  };
  state.selected = {
    ...state.selected!,
    session: { ...state.selected!.session, control, process },
    approvals: [],
  };
  return state;
}

const toolsSummary = () => screen.queryByText(/^Tools: /)?.closest("summary") ?? null;

it("an existing session's Tools picker shows the stored choice of the latest state and sends the change", () => {
  const view = mountSession(withProcess({ edit: "ask", bash: "allow", web: "ask" }));
  expect(toolsSummary()?.getAttribute("title")).toBe("Tools: Read, Edit ask, Bash, Web ask");
  const popup = toolsSummary()!.parentElement as HTMLElement;
  const [edit, bash, web] = Array.from(popup.querySelectorAll("select"));
  expect([edit!.value, bash!.value, web!.value]).toEqual(["ask", "allow", "ask"]);
  fireEvent.change(bash!, { target: { value: "ask" } });
  expect(view.posted.filter((m) => m.type === "tools")).toEqual([
    { type: "tools", host: "local", session: 1, tools: { edit: "ask", bash: "ask", web: "ask" } },
  ]);
  // The picker shows what the host stored, as the next state brings it.
  view.update(withProcess({ edit: "ask", bash: "ask", web: "allow" }));
  expect(toolsSummary()?.getAttribute("title")).toBe("Tools: Read, Edit ask, Bash ask, Web");
});

it("keeps the Tools picker beside a message while a request of the session waits (section 6.5)", () => {
  const state = windowFixture();
  expect(state.selected!.approvals.map((approval) => approval.state)).toEqual(["pending"]);
  expect(state.selected!.session.control).toBe("driven");
  const view = mountSession(state);
  expect(screen.getByRole("radio", { name: /^Message/ }).getAttribute("aria-checked")).toBe("true");
  expect(toolsSummary()?.getAttribute("title")).toBe("Tools: Read, Edit, Bash ask, Web ask");
  // What it changes is asked from the next request on: the one that waits keeps its card.
  const bash = toolsSummary()!.parentElement!.querySelectorAll("select")[1]!;
  fireEvent.change(bash, { target: { value: "allow" } });
  expect(view.posted.filter((m) => m.type === "tools")).toEqual([
    {
      type: "tools",
      host: "local",
      session: 1,
      tools: { edit: "allow", bash: "allow", web: "ask" },
    },
  ]);
  expect(view.container.querySelector(".ap-card")).toBeTruthy();
});

it("an attached session's composer has no Tools picker; its New task has the new task's", () => {
  const view = mountSession(withProcess({ edit: "ask", bash: "ask", web: "ask" }, "attached"));
  expect(screen.getByRole("radio", { name: /^Message/ }).getAttribute("aria-checked")).toBe("true");
  expect(toolsSummary()).toBeNull();
  // A Codex session that detached is observed and keeps its process: no picker either.
  view.update(withProcess({ edit: "ask", bash: "ask", web: "ask" }, "observed"));
  expect(toolsSummary()).toBeNull();
  view.key("newTask");
  expect(toolsSummary()?.getAttribute("title")).toBe("Tools: Read, Edit, Bash ask, Web ask");
});

const field = () => screen.getByRole("textbox") as HTMLTextAreaElement;
/** Whether VS Code's focus is in the page, as Chromium says it. */
const pageHasFocus = (has: boolean) => vi.spyOn(document, "hasFocus").mockReturnValue(has);
const selects = (page: ReturnType<typeof mountSession>) =>
  page.posted.filter((message) => message.type === "select");
/** The live window as the extension shows it once the page's last Start made its session `id`. */
function started(page: ReturnType<typeof mountSession>, id = 1) {
  const state = windowFixture();
  const request = page.posted.filter((message) => message.type === "start").at(-1)!.request!;
  state.selected!.session = { ...state.selected!.session, id };
  state.composer.started = [{ id: request, host: "local", session: id }];
  return state;
}

it("the keyboard goes on from Start on the start page to the message of the started session", () => {
  pageHasFocus(true);
  const page = mountSession(windowFixture("empty"));
  const task = field();
  task.focus();
  fireEvent.change(task, { target: { value: "Add one test" } });
  page.key("send");
  // The host answers a moment later: the start page stays until then, its field empty.
  page.update(windowFixture("empty"));
  expect(document.activeElement).toBe(task);
  page.update(started(page));
  // One field for the life of the page: it stands under the session now, with the cursor.
  expect(field()).toBe(task);
  expect(document.activeElement).toBe(task);
  expect(field().value).toBe("");
  expect(screen.getByRole("radio", { name: /^Message/ }).getAttribute("aria-checked")).toBe("true");
});

it("the keyboard goes on from Start under an earlier session to the started one", () => {
  pageHasFocus(true);
  const earlier = windowFixture();
  const page = mountSession(earlier);
  page.key("newTask");
  field().focus();
  fireEvent.change(field(), { target: { value: "Add one test" } });
  page.key("send");
  // States of the earlier session still come, and one of no session, before the started one's.
  page.update({ ...earlier, now: earlier.now + 100 });
  page.update(windowFixture("empty"));
  page.update(started(page, 77));
  expect(document.activeElement).toBe(field());
  expect(field().dataset.draft).toBe("local:77");
  // Asked for once: another session that comes by itself later takes nothing.
  page.update(windowFixture("empty"));
  expect(document.activeElement).toBe(document.body);
});

it("after Start the field waits for the page's focus while the person types in an editor", () => {
  const has = pageHasFocus(true);
  const page = mountSession(windowFixture("empty"));
  field().focus();
  fireEvent.change(field(), { target: { value: "Add one test" } });
  page.key("send");
  has.mockReturnValue(false);
  const takes = vi.spyOn(HTMLElement.prototype, "focus");
  page.update(started(page));
  // It takes no focus from the editor, and is where the page's own focus goes on.
  expect(takes).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(field());
});

it("a session that comes by itself takes no words meant for a task", () => {
  pageHasFocus(true);
  // Nothing typed yet: the page goes to the session, and the keyboard does not.
  const page = mountSession(windowFixture("empty"));
  field().focus();
  expect(selects(page)).toEqual([]);
  page.update(windowFixture());
  expect(document.activeElement).toBe(document.body);
  page.unmount();

  // A task begun there keeps the start page: the window is told once, not at each letter.
  const second = mountSession(windowFixture("empty"));
  field().focus();
  for (const value of ["A", "Ad", "Add"]) fireEvent.change(field(), { target: { value } });
  expect(selects(second)).toEqual([{ type: "select", host: "local", session: null }]);
  second.unmount();

  // The New Run form is a task begun there too.
  const third = mountSession(windowFixture("empty"));
  third.signal({ type: "focus", target: "newRun" });
  expect(selects(third)).toEqual([{ type: "select", host: "local", session: null }]);
});

it("a task being written goes on where it was when the page changes around it", () => {
  pageHasFocus(true);
  const page = mountSession(windowFixture("empty"));
  page.key("newTask");
  const task = field();
  task.focus();
  fireEvent.change(task, { target: { value: "Add one test" } });
  task.setSelectionRange(3, 3);
  // Something else of LEMON shows a session: the status bar, a notification.
  page.update(windowFixture());
  expect(field()).toBe(task);
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe("Add one test");
  expect([field().selectionStart, field().selectionEnd]).toEqual([3, 3]);
  expect(screen.getByRole("radio", { name: /^New task/ }).getAttribute("aria-checked")).toBe(
    "true",
  );
});

it("a session chosen from the list with the mouse leaves the focus on its row", () => {
  pageHasFocus(true);
  const empty = { ...windowFixture(), selected: null, start: windowFixture("empty").start };
  const page = mountSession(empty);
  field().focus();
  const row = document.querySelector<HTMLElement>("[data-session-row]")!;
  row.focus();
  fireEvent.click(row);
  page.update(windowFixture());
  expect(document.activeElement).toBe(row);
});
