// @vitest-environment jsdom
// Pause and Stop of a session LEMON does not lead (docs/extension.md sections 4.13, 6.5 and 11.6): one in
// the person's own terminal, or one attached to the Codex daemon. LEMON can hold it and stop its
// turn; the process is the person's, so nothing there offers to end it.
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Session } from "../../src/shared/journal";
import { isRunning } from "../../src/shared/running";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const KEYS = { pause: "Alt+P", stop: "Alt+X", send: "Ctrl+Enter" };
const paused = {
  state: "paused",
  process: null,
  now: { activity: "paused", text: { code: "now.paused", text: "Paused by you", args: {} } },
} as unknown as Partial<Session>;
const running = {
  state: "running",
  process: null,
  now: { activity: "thinking", text: { code: "now.thinking", text: "Thinking", args: {} } },
} as unknown as Partial<Session>;

/** The live window, nothing waiting in it, with its selected session changed. */
function withSession(change: Partial<Session>) {
  const state = windowFixture();
  const selected = state.selected!;
  selected.approvals = [];
  selected.questions = [];
  selected.session = { ...selected.session, control: "observed", hooked: true, ...change };
  state.sessions = [{ host: "local", session: selected.session, pending: 0, group: "running" }];
  return state;
}

const stop = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Stop/ });
const menu = () => document.querySelector("details.session-stop");
const hints = () => document.querySelector(".session-keys")?.textContent ?? "";
const TOOLS = ["claude-code", "codex", "cursor"] as const;

describe("a session in the person's own terminal", () => {
  it("has a Stop that stops the turn at once, with no menu and no End session", () => {
    for (const tool of TOOLS) {
      const view = mountSession(withSession({ actor: tool, tool, ...running }), { keys: KEYS });
      expect(menu(), tool).toBeNull();
      expect(screen.queryByText("End session"), tool).toBeNull();
      expect(stop().title, tool).toBe("Stop this turn");
      expect(stop().textContent, tool).toContain("Alt+X");
      fireEvent.click(stop());
      view.key("stop");
      const sent = view.posted.filter(({ type }) => type === "interrupt" || type === "stop");
      expect(sent, tool).toEqual([
        { type: "interrupt", host: "local", session: withSession({}).selected!.session.id },
        { type: "interrupt", host: "local", session: withSession({}).selected!.session.id },
      ]);
      view.unmount();
    }
  });

  it("offers Continue in place of Pause while it is paused, and Stop ends the pause", () => {
    for (const tool of TOOLS) {
      const state = withSession({ actor: tool, tool, ...paused });
      const view = mountSession(state, { keys: KEYS });
      expect(document.querySelector(".session-state-chip")?.textContent, tool).toBe("Paused");
      expect(document.querySelector(".session-now dd")?.textContent, tool).toBe("Paused by you");
      expect(screen.queryByRole("button", { name: /^Pause/ }), tool).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /^Continue(?! in)/ }));
      view.key("pause");
      expect(view.posted.filter(({ type }) => type === "continue")).toHaveLength(2);
      expect(view.posted.some(({ type }) => type === "pause")).toBe(false);
      expect(hints(), tool).toMatch(/Continue.*Stop/);
      fireEvent.click(stop());
      view.key("stop");
      expect(view.posted.filter(({ type }) => type === "interrupt")).toHaveLength(2);
      // It is listed, and no count of running sessions has it.
      expect(isRunning(state.selected!.session)).toBe(false);
      expect(document.querySelector(".session-list")?.textContent, tool).toContain("Paused");
      view.unmount();
    }
  });

  it("has both off, in the words of its state, while desktop does not answer", () => {
    for (const [change, hold] of [
      [running, "Pause"],
      [paused, "Continue"],
    ] as const) {
      const state = withSession(change);
      state.selected!.host = "desktop";
      state.sessions[0]!.host = "desktop";
      state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "lost" });
      const view = mountSession(state);
      const names = Array.from(
        document.querySelectorAll<HTMLButtonElement>(".session-live-controls button.rm-off"),
        (button) => [button.textContent, button.disabled],
      );
      expect(names).toEqual([
        [hold, true],
        ["Stop", true],
      ]);
      view.unmount();
    }
  });

  it("says in Korean what the one Stop does", () => {
    const view = mountSession(withSession(running));
    view.language("ko");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /^중지/ }).title).toBe(
      "이번 턴 중지",
    );
  });

  it("keeps a message to Claude Code until its turn ends, also while that turn is paused", () => {
    for (const state of [running, paused]) {
      const view = mountSession(withSession(state));
      const send = document.querySelector<HTMLButtonElement>(".session-send")!;
      expect(send.textContent).toContain("Continue in LEMON when this turn ends");
      view.unmount();
    }
    mountSession(withSession({ ...running, state: "idle" }));
    expect(document.querySelector(".session-send")?.textContent).toContain("Continue in LEMON");
    expect(document.querySelector(".session-send")?.textContent).not.toContain("when");
  });
});

describe("a session attached to the Codex daemon", () => {
  const codex = { actor: "codex", tool: "codex", control: "attached" } as const;
  const process = (state: string) => ({ state }) as Session["process"];

  it("has the same one Stop during a turn, and none while it is paused: no turn runs then", () => {
    const view = mountSession(withSession({ ...codex, ...running, process: process("running") }));
    expect(menu()).toBeNull();
    fireEvent.click(stop());
    expect(view.posted.some(({ type }) => type === "interrupt")).toBe(true);
    view.update(withSession({ ...codex, ...paused, process: process("paused") }));
    expect(screen.getByRole("button", { name: /^Continue/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull();
  });
});

describe("a session LEMON leads", () => {
  const items = () =>
    Array.from(document.querySelectorAll('.session-stop [role="menuitem"]'), (i) => i.textContent);
  const process = (state: string) => ({ state }) as Session["process"];

  it("keeps its menu, whose Stop this turn stands only while there is a turn to stop", () => {
    const driven = (change: Partial<Session>) => withSession({ control: "driven", ...change });
    const view = mountSession(driven({ ...running, process: process("running") }), { keys: KEYS });
    expect(items()).toEqual(["Stop this turn", "End session"]);
    // It waits for its pause point: the host still takes the stop.
    view.update(driven({ ...running, process: process("pausing") }));
    expect(items()).toEqual(["Stop this turn", "End session"]);
    // The pause ended the turn: the host would refuse to stop it.
    view.update(driven({ ...paused, process: process("paused") }));
    expect(items()).toEqual(["End session"]);
    view.key("stop");
    expect(view.posted.some(({ type }) => type === "interrupt")).toBe(false);
  });
});
