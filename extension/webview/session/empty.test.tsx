// @vitest-environment jsdom
// Section 6.10: the session list and the timeline, empty, each with one sentence and one action
// that is a message that exists.
import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import type { SessionWindowState } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

function withDesktop(state: SessionWindowState, hostState: "connected" | "lost" | "refused") {
  state.hosts.push({
    ...state.hosts[0]!,
    id: "desktop",
    label: "desktop" as const,
    state: hostState,
  });
  return state;
}

it("no session at all: a sentence and Import a past session…", () => {
  const view = mountSession(windowFixture("empty"));
  expect(screen.getByText(/^No sessions in .* yet$/)).toBeTruthy();
  fireEvent.click(screen.getAllByRole("button", { name: "Import a past session…" })[0]!);
  expect(view.posted).toContainEqual({ type: "importSession" });
});

it("a filter that matches nothing: a sentence and Clear filters, which shows the sessions again", () => {
  const view = mountSession(windowFixture());
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "no such session" } });
  expect(screen.getByText("No sessions match the filters.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Shorter README/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
  expect(screen.getByRole("button", { name: /Shorter README/ })).toBeTruthy();
  expect(view.posted).toEqual([]);
});

it("a desktop that is connected and has no session: a sentence and New task on desktop, which aims the composer at desktop", () => {
  const state = withDesktop(windowFixture(), "connected");
  state.workspaces.push({ host: "desktop", workspace: state.workspaces[0]!.workspace });
  mountSession(state);
  expect(screen.getByText("No session on the desktop yet.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "New task on desktop" }));
  const where = screen.getByRole("combobox", { name: "Host" }) as HTMLSelectElement;
  expect(where.value).toBe("desktop");
});

it("a desktop whose link is lost, with no session: the sentence names the state and Retry now sends retryLink", () => {
  const state = withDesktop(windowFixture(), "lost");
  const view = mountSession(state);
  expect(
    screen.getByText(
      "LEMON cannot reach the desktop (Reconnecting). Its sessions show again when the link is back.",
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Retry now/ }));
  expect(view.posted).toContainEqual({ type: "retryLink", host: "desktop" });
});

it("a desktop with sessions, and the local group with none, are told apart", () => {
  const state = withDesktop(windowFixture(), "refused");
  state.sessions = state.sessions.map((row) => ({ ...row, host: "desktop" }));
  mountSession(state);
  expect(screen.getByText("No session on this computer yet.")).toBeTruthy();
  expect(screen.queryByText(/LEMON cannot reach the desktop/)).toBeNull();
});

it("Korean: the desktop sentence and the actions are Korean", () => {
  const state = withDesktop(windowFixture(), "lost");
  const view = mountSession(state);
  view.language("ko");
  expect(screen.getByText(/^데스크톱에 연결할 수 없습니다\(.+\)\./)).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "no such session" } });
  expect(screen.getByRole("button", { name: "필터 지우기" })).toBeTruthy();
});

function emptyTimeline(change: (state: SessionWindowState) => void) {
  const state = windowFixture();
  const selected = state.selected!;
  selected.events = [];
  selected.steps = [];
  selected.episodes = [];
  selected.hasEarlier = false;
  selected.editingNow = null;
  selected.approvals = [];
  selected.questions = [];
  change(state);
  const view = mountSession(state);
  const timeline = within(document.querySelector<HTMLElement>(".session-timeline") as HTMLElement);
  return { view, timeline };
}

it("a running agent session with no events: a sentence and Message, which focuses the composer", () => {
  const { timeline } = emptyTimeline((state) => {
    state.selected!.session = { ...state.selected!.session, state: "running" };
  });
  expect(timeline.getByText("Recorded events will appear here.")).toBeTruthy();
  fireEvent.click(timeline.getByRole("button", { name: /^Message / }));
  expect(document.activeElement?.tagName).toBe("TEXTAREA");
});

it("a paused session with no events offers Continue, an ended one Resume session", () => {
  const paused = emptyTimeline((state) => {
    state.selected!.session = { ...state.selected!.session, state: "paused" };
  });
  fireEvent.click(paused.timeline.getByRole("button", { name: "Continue" }));
  expect(paused.view.posted.at(-1)).toMatchObject({ type: "continue", host: "local" });
  paused.view.unmount();
  const ended = emptyTimeline((state) => {
    state.selected!.session = { ...state.selected!.session, state: "ended", ended: 1 };
  });
  fireEvent.click(ended.timeline.getByRole("button", { name: "Resume session" }));
  expect(ended.view.posted.at(-1)).toMatchObject({ type: "resume", host: "local" });
});

it("a desktop session with no events while the link is lost: Resume session is off, Open in Changes is not", () => {
  const { view, timeline } = emptyTimeline((state) => {
    withDesktop(state, "lost");
    state.hosts.at(-1)!.lostAt = 1;
    state.selected!.host = "desktop";
    state.selected!.session = {
      ...state.selected!.session,
      host: "desktop",
      state: "ended",
      ended: 1,
    };
  });
  const resume = timeline.getByRole("button", { name: "Resume session" }) as HTMLButtonElement;
  expect(resume.disabled).toBe(true);
  fireEvent.click(resume);
  expect(view.posted.some((message) => message.type === "resume")).toBe(false);
});

it("a person session with no events offers Open in Changes for its session", () => {
  const { view, timeline } = emptyTimeline((state) => {
    state.selected!.session = {
      ...state.selected!.session,
      actor: "person",
      tool: "person",
      control: null,
      process: null,
      model: null,
    };
    state.composer.mode = "newTask";
  });
  fireEvent.click(timeline.getByRole("button", { name: "Open in Changes" }));
  expect(view.posted.at(-1)).toMatchObject({
    type: "openTab",
    tab: "changes",
    host: "local",
    scope: { session: 1 },
  });
});
