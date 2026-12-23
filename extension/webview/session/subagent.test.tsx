// @vitest-environment jsdom
// What a sub-agent said (docs/extension.md sections 7.2 and 7.3): a row of the raw events with the
// icon of the sub-agent events, and never the words of the session.
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Coded, JournalEvent } from "../../src/shared/journal";
import type { Now } from "../../src/shared/session";
import { windowFixture } from "./fixture";
import { eventIcon, eventWords, rowOutcome, stateOf } from "./presentation";
import { mountSession } from "./testHarness";
import { saidByStep } from "./Timeline";

const LONG = `The cause is in units.js. ${"It parses the size as a number. ".repeat(10)}`.trim();

function said(text: string, subagent: string | null): JournalEvent {
  const words = `${text.slice(0, 120)}…`;
  return {
    ...windowFixture().selected!.events[0]!,
    id: 900,
    seq: 900,
    step: null,
    kind: "message",
    summary: subagent ? `Sub-agent: ${words}` : `Replied: ${words}`,
    summaryCode: subagent
      ? { code: "summary.message.subagent", args: { text: words }, text: `Sub-agent: ${words}` }
      : null,
    detail: { kind: "message", text, phase: "commentary", ...(subagent ? { subagent } : {}) },
  };
}

describe("the words of a sub-agent", () => {
  it("are one row that says whose they are, whole and once, in both languages", () => {
    const state = windowFixture();
    state.selected!.events = [...state.selected!.events, said(LONG, "toolu_task")];
    const view = mountSession(state);
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    const row = () => view.container.querySelector("[data-event-id='900']")!;
    expect(row().textContent).toContain(`Sub-agent: ${LONG}`);
    expect(row().textContent!.split("The cause is in units.js.")).toHaveLength(2);
    expect(row().querySelector(".codicon-type-hierarchy-sub")).not.toBeNull();
    view.language("ko");
    expect(row().textContent).toContain(`하위 에이전트: ${LONG}`);
    expect(eventWords(said(LONG, "toolu_task")).text).toBeNull();
  });

  it("have the icon of a sub-agent, the session's own words keep theirs", () => {
    expect(eventIcon(said(LONG, "thread-2"))).toBe("type-hierarchy-sub");
    expect(eventIcon(said(LONG, null))).toBe("comment");
  });

  it("are not taken for a step of the session that says the same", () => {
    expect(saidByStep(said("Done.", null), { text: "Done." })).toBe(true);
    expect(saidByStep(said("Done.", "toolu_task"), { text: "Done." })).toBe(false);
  });
});

/** A command, as the hook or the transcript tells it, of a sub-agent or of the session itself. */
function ran(subagent: string | null): JournalEvent {
  return {
    ...said("", null),
    kind: "command",
    summary: "Ran sleep 20 and 1 more",
    summaryCode: null,
    detail: {
      kind: "command",
      command: "sleep 20 && grep -n require src/index.js",
      exitCode: 0,
      failed: false,
      check: false,
      output: "",
      durationMs: 20_000,
      declined: false,
      ...(subagent ? { subagent } : {}),
    },
  };
}

describe("the calls of a sub-agent", () => {
  it("say whose they are, the session's own do not", () => {
    const words = (subagent: string | null) => {
      const state = windowFixture();
      state.selected!.events = [...state.selected!.events, ran(subagent)];
      const view = mountSession(state);
      fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
      const row = () => view.container.querySelector("[data-event-id='900']")!.textContent!;
      const english = row();
      view.language("ko");
      const korean = row();
      view.unmount();
      return [english, korean] as const;
    };
    const [english, korean] = words("a1");
    expect(english).toContain("Sub-agent: Ran sleep 20 and 1 more");
    expect(korean).toContain("하위 에이전트: ");
    const own = words(null);
    expect(own[0]).toContain("Ran sleep 20 and 1 more");
    expect(own.join()).not.toMatch(/Sub-agent|하위 에이전트/);
  });

  it("keep the icon of what they did", () => {
    expect(eventIcon(ran("a1"))).toBe("terminal");
  });
});

describe("the DOING line", () => {
  const COMMAND = { command: "npm test", seconds: 3 };
  const PATH = { path: "src/cart.ts" };
  /** The line above the timeline and the one of the session's row, in both languages. */
  function lines(activity: Now["activity"], code: string, args: Coded["args"]) {
    const state = windowFixture();
    const session = state.selected!.session;
    session.state = "running";
    session.now = {
      ...session.now!,
      activity,
      provenance: "fact",
      command: activity === "command" ? "npm test" : null,
      since: state.now - 12_000,
      text: { code, args, text: "" },
    };
    const own = state.sessions.find((row) => row.session.id === session.id)!;
    const row = () => rowOutcome({ ...own, session, pending: 0, group: "running" }, state.now).text;
    const view = mountSession(state);
    const line = () => view.container.querySelector(".session-now")!.textContent!;
    const read = () => {
      expect(line()).toContain(row());
      return row();
    };
    const english = read();
    view.language("ko");
    const korean = read();
    view.language("en");
    view.unmount();
    return [english, korean];
  }

  it.each([
    [
      "command",
      "now.subagentCommand",
      COMMAND,
      "Running npm test for 12 s",
      "npm test 실행 중 · 12초",
    ],
    ["edit", "now.subagentEdit", PATH, "Editing src/cart.ts", "src/cart.ts 수정 중"],
    ["read", "now.subagentRead", PATH, "Reading src/cart.ts", "src/cart.ts 읽는 중"],
  ] as const)("says whose %s it is, a sub-agent's", (activity, code, args, english, korean) => {
    expect(lines(activity, code, args)).toEqual([
      `Sub-agent: ${english}`,
      `하위 에이전트: ${korean}`,
    ]);
    const own = code.replace(/subagent(.)/, (_, first: string) => first.toLowerCase());
    expect(lines(activity, own, args)).toEqual([english, korean]);
  });
});

describe("a turn that ended while a sub-agent works in the background", () => {
  it("says for what the session waits, not Done, and has a row once the sub-agent ended", () => {
    const state = windowFixture();
    const session = state.selected!.session;
    session.state = "idle";
    session.process = null;
    session.now = {
      ...session.now!,
      activity: "idle",
      provenance: "fact",
      text: {
        code: "now.background",
        args: {},
        text: "Waiting for a sub-agent in the background",
      },
    };
    expect(stateOf(session)).toBe("idle");
    const ended: JournalEvent = {
      ...said("", null),
      kind: "subagent",
      summary: "A subagent failed: Run the tests",
      summaryCode: null,
      detail: {
        kind: "subagent",
        phase: "end",
        agent: "toolu_a",
        description: "Run the tests",
        type: null,
        status: "failed",
      },
    };
    state.selected!.events = [...state.selected!.events, ended];
    const view = mountSession(state);
    const doing = () => view.container.querySelector(".session-now")!.textContent;
    const row = () => view.container.querySelector("[data-event-id='900']")?.textContent;
    expect(doing()).toContain("Waiting for a sub-agent in the background");
    expect(row()).toContain("A subagent failed: Run the tests");
    view.language("ko");
    expect(doing()).toContain("백그라운드의 하위 에이전트를 기다리는 중");
    expect(row()).toContain("하위 에이전트 실패: Run the tests");
  });
});
