// @vitest-environment jsdom
// The row of a Run in the session list (docs/extension.md section 6.3).
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SessionWindowState } from "../../src/shared/messages";
import { RUN, windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const NAME = "Run #7 · CSV import dates";
const group = () => screen.getByRole("group", { name: NAME });
const buttons = () => within(group()).getAllByRole("button");
const agent = (name: RegExp) => within(group()).getByRole("button", { name });
/** The page with session `id` open. */
const open = (state: SessionWindowState, id: number): SessionWindowState => ({
  ...state,
  selected: {
    ...state.selected!,
    session: state.sessions.find((row) => row.session.id === id)!.session,
    approvals: [],
  },
});

describe("the row of a Run", () => {
  it("is one group with a control for its title and one for each agent", () => {
    const { container, language } = mountSession(windowFixture());
    expect(buttons().map((button) => button.textContent)).toEqual([
      `${NAME}3m`,
      "XCodex · Running npm test for 4 s",
      "CClaude Code · 1 check failed",
    ]);
    // No control stands in another one.
    expect(container.querySelector("button button")).toBeNull();
    // Its agents are no rows of their own.
    expect(screen.getAllByText(/CSV import dates/)).toHaveLength(1);
    expect(container.querySelector(".session-group")!.textContent).toBe("RUNNING 4 · 1 DONE");
    language("ko");
    expect(
      within(screen.getByRole("group", { name: "격리 실행 #7 · CSV import dates" }))
        .getAllByRole("button")
        .slice(1)
        .map((button) => button.textContent),
    ).toEqual(["XCodex · npm test 실행 중 · 4초", "CClaude Code · 검사 1개 실패"]);
  });

  it("opens the Run from its title and a session from each agent's line", () => {
    const { posted } = mountSession(windowFixture());
    fireEvent.click(buttons()[0]!);
    expect(posted).toContainEqual({
      type: "openTab",
      tab: "run",
      host: "local",
      workspace: "expense-cli",
      run: RUN,
    });
    expect(posted.filter((message) => message.type === "select")).toEqual([]);
    fireEvent.click(agent(/Claude Code/));
    expect(posted).toContainEqual({ type: "select", host: "local", session: 8 });
  });

  it("marks the chosen agent's line, not the whole row", () => {
    const { container } = mountSession(open(windowFixture(), 8));
    const marked = [...container.querySelectorAll(".session-list [aria-current]")];
    expect(marked).toEqual([agent(/Claude Code/)]);
    expect(group().closest("[aria-current]")).toBeNull();
  });

  it("is walked by the arrow keys and by the previous and next session", () => {
    const state = windowFixture();
    // Another session worked between the two agents.
    const [first, codex, readme, report, claude, ...rest] = state.sessions;
    state.sessions = [first!, claude!, readme!, codex!, report!, ...rest];
    const view = mountSession(state);
    const [title, ...lines] = buttons();
    title!.focus();
    for (const line of lines) {
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      expect(document.activeElement).toBe(line);
    }
    const next = (from: number, key: "nextSession" | "previousSession") => {
      view.update(open(state, from));
      view.posted.length = 0;
      view.key(key);
      return view.posted.find((message) => message.type === "select");
    };
    expect([1, 2, 8].map((id) => next(id, "nextSession"))).toMatchObject([
      { session: 2 },
      { session: 8 },
      { session: 3 },
    ]);
    expect(next(3, "previousSession")).toMatchObject({ session: 8 });
  });

  it("stays whole while a filter keeps one of its agents, and is found by its title", () => {
    const { container } = mountSession(windowFixture());
    const search = (value: string) =>
      fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
    search("1 check failed");
    expect(buttons()).toHaveLength(3);
    expect(container.querySelectorAll("[data-session-row]")).toHaveLength(3);
    search("run #7");
    expect(buttons()).toHaveLength(3);
    search("README examples");
    expect(screen.queryByRole("group", { name: NAME })).toBeNull();
  });

  it("is under RUNNING while one of its agents is, and under RECENT once all ended", () => {
    const state = windowFixture();
    const end = (id: number, ago: number) => {
      const row = state.sessions.find((item) => item.session.id === id)!;
      row.session = { ...row.session, state: "ended", ended: state.now - ago * 60_000 };
      row.group = "recent";
    };
    const heading = () => group().closest("ul")!.previousElementSibling!.textContent;
    end(8, 25);
    const first = mountSession(state);
    // The agent that ended is listed there, and counted.
    expect(heading()).toBe("RUNNING 4 · 1 ENDED");
    expect(buttons()).toHaveLength(3);
    first.unmount();
    end(2, 120);
    mountSession(state);
    expect(heading()).toBe("RECENT");
    // The Run ended when its last agent did.
    expect(within(buttons()[0]!).getByText("25m")).toBeTruthy();
  });

  it("is a group with one agent too, and a plain row without its Run's number", () => {
    const state = windowFixture();
    state.sessions = state.sessions.filter((row) => row.session.id !== 8);
    const alone = mountSession(state);
    expect(buttons()).toHaveLength(2);
    alone.unmount();
    delete state.runs;
    mountSession(state);
    expect(screen.queryByRole("group", { name: NAME })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /CSV import dates.*Codex/ }));
  });

  it("counts what waits in the line of the agent that asks", () => {
    const state = windowFixture();
    state.sessions.find((row) => row.session.id === 2)!.pending = 1;
    mountSession(state);
    expect(agent(/Codex/).textContent).toContain("Waiting for approval");
    expect(within(agent(/Codex/)).getByLabelText("1 pending request")).toBeTruthy();
    expect(buttons()[0]!.textContent).toBe(`${NAME}3m`);
  });
});
