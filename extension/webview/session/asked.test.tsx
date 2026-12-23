// @vitest-environment jsdom
// The rows of a call and of its request (docs/extension.md sections 4.12 and 6.4): while the
// request waits, or once it ended without an answer, nothing ran and the request's row stands for
// the call.
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JournalEvent } from "../../src/shared/journal";
import type { Question, Step } from "../../src/shared/session";
import { windowFixture } from "./fixture";
import { mountSession, painted } from "./testHarness";

const COMMAND = 50;
const REQUEST = 51;

const QUESTION: Question = {
  ...{ id: "q-1", session: 0, episode: null, question: "Which file?", options: [] },
  ...{ default: null, why: null, key: null, state: "pending", answer: null, option: null },
  ...{ decision: null, seq: 61 },
};

/** The live window with a command and its request as the newest events. */
function asking(code: string, summary: string, declined = false, call: string | null = "c-1") {
  const state = windowFixture();
  const selected = state.selected!;
  const base = {
    ...selected.events[1]!,
    step: null,
    at: selected.session.started + 366_000,
    call,
  };
  const command: JournalEvent = {
    ...base,
    id: COMMAND,
    seq: COMMAND,
    detail: {
      kind: "command",
      command: "touch x",
      exitCode: null,
      failed: false,
      check: false,
      output: "",
      durationMs: null,
      declined,
    },
    summary,
    summaryCode: { code, args: { command: "touch x" }, text: summary },
  };
  const request: JournalEvent = {
    ...base,
    id: REQUEST,
    seq: REQUEST,
    call: "c-1",
    detail: { kind: "approval", approval: "a-1", phase: "requested", decision: null },
    summary: "Run touch x",
    summaryCode: { code: "approval.title.run", args: { command: "touch x" }, text: "Run touch x" },
  };
  selected.events = [...selected.events, command, request];
  return state;
}

const row = (container: HTMLElement, id: number) =>
  container.querySelector(`.session-timeline [data-event-id="${id}"]`);

describe("section 4.12: a call whose request let nothing through", () => {
  it.each([
    ["summary.command.asked", "Waiting for approval to run touch x", "touch x 실행 승인 대기 중"],
    [
      "summary.command.notRun",
      "Did not run touch x (not allowed)",
      "touch x 실행 안 함 (허용되지 않음)",
    ],
  ])("%s: the request's row stands for it", (code, summary, korean) => {
    const view = mountSession(asking(code, summary));
    expect(row(view.container, REQUEST)?.textContent).toContain("Run touch x");
    expect(row(view.container, COMMAND)).toBeNull();
    // The list of every event still has it, and it does not say that it ran.
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    expect(row(view.container, COMMAND)?.textContent).toContain(summary);
    view.language("ko");
    expect(row(view.container, COMMAND)?.textContent).toContain(korean);
  });

  it.each([
    ["summary.read.asked", "Waiting for approval to read ../a.md", "../a.md 읽기 승인 대기 중"],
    [
      "summary.read.notRead",
      "Did not read ../a.md (not allowed)",
      "../a.md 읽지 않음 (허용되지 않음)",
    ],
  ])("%s: a read follows the same rule and never says that it read", (code, summary, korean) => {
    const reads = (call: string) => {
      const state = asking(code, summary, false, call);
      const event = state.selected!.events.find(({ id }) => id === COMMAND)!;
      event.detail = { kind: "read", paths: ["../a.md"], notRead: true };
      event.summaryCode = { code, args: { path: "../a.md" }, text: summary };
      return state;
    };
    const view = mountSession(reads("c-1"));
    expect(row(view.container, COMMAND)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    expect(row(view.container, COMMAND)?.textContent).toContain(summary);
    expect(row(view.container, COMMAND)?.textContent).not.toContain("Read 1 file");
    view.language("ko");
    expect(row(view.container, COMMAND)?.textContent).toContain(korean);
  });

  it("has its own row once it runs, once the agent reports it, and without its request", () => {
    const ran = mountSession(asking("summary.command.ran", "Ran touch x"));
    expect(row(ran.container, COMMAND)?.textContent).toContain("Ran touch x");
    ran.unmount();
    const summary = "Did not run touch x (not allowed)";
    const reported = mountSession(asking("summary.command.notRun", summary, true));
    expect(row(reported.container, COMMAND)?.textContent).toContain(summary);
    reported.unmount();
    // The request is not among the loaded events: the row is all there is.
    const waiting = "Waiting for approval to run touch x";
    const alone = mountSession(asking("summary.command.asked", waiting, false, "c-other"));
    expect(row(alone.container, COMMAND)?.textContent).toContain(waiting);
  });
});

describe("section 6.4: a command that runs is not one that ran", () => {
  const running = (code: string, args: Record<string, unknown>, summary: string) => {
    const state = asking(code, summary);
    const { events, session } = state.selected!;
    const command = events.find(({ id }) => id === COMMAND)!;
    command.summaryCode = { code, args: { ...args, count: 0 }, text: summary } as never;
    session.now = { ...session.now!, activity: "step", runs: [COMMAND] };
    return state;
  };
  const NODE = { language: "Node", lines: 3 };

  it.each([
    [
      "summary.command.ran",
      { command: "npm test" },
      "npm test",
      "Ran",
      "Running",
      "npm test 실행 중",
    ],
    [
      "summary.command.script",
      NODE,
      "a Node script (3 lines)",
      "Ran",
      "Running",
      "Node 스크립트 실행 중 (3줄)",
    ],
    ["summary.command.write", { path: "a.txt" }, "a.txt", "Wrote", "Writing", "a.txt 작성 중"],
  ])("%s says so until its end is reported", (code, args, what, past, now, korean) => {
    const state = running(code, args, `${past} ${what}`);
    const view = mountSession(state);
    const said = () =>
      row(view.container, COMMAND)!.querySelector(".session-event-summary")!.textContent;
    expect(said()).toBe(`${now} ${what}`);
    view.language("ko");
    expect(said()).toBe(korean);
    view.language("en");
    // Its end is reported, or the session is over and nobody will report it.
    for (const over of [
      { now: { ...state.selected!.session.now!, runs: [] } },
      { state: "ended" },
    ]) {
      const after = structuredClone(state);
      Object.assign(after.selected!.session, over);
      if ("state" in over) after.sessions.forEach((item) => Object.assign(item.session, over));
      view.update(after);
      expect(said()).toBe(`${past} ${what}`);
    }
  });

  it("a command with notes says both, and one that waits for approval keeps its own words", () => {
    const body = { code: "summary.command.ran", args: { command: "npm test", count: 0 }, text: "" };
    const both = running("summary.command.ranNoted", { body, noted: "kelvin" }, "Ran npm test");
    const view = mountSession(both);
    expect(row(view.container, COMMAND)?.textContent).toContain("Running npm test · noting kelvin");
    view.unmount();
    const waiting = "Waiting for approval to run touch x";
    const asked = asking("summary.command.asked", waiting, false, "c-other");
    const { session } = asked.selected!;
    session.now = { ...session.now!, runs: [COMMAND] };
    expect(row(mountSession(asked).container, COMMAND)?.textContent).toContain(waiting);
  });
});

describe("section 6.4: a call behind a request nobody has answered", () => {
  const NEXT = 60;
  const SIGNAL = {
    id: "r-next",
    kind: "outside-write",
    severity: "danger",
    text: {
      code: "risk.outsideWrite",
      args: { path: "/srv/note.txt" },
      text: "Writes outside the repository: /srv/note.txt",
    },
    event: NEXT,
    approval: null,
    path: "/srv/note.txt",
    command: "touch /srv/note.txt",
    at: 0,
  } as const;

  /** The agent named `touch /srv/note.txt` after a call that waits for the person. */
  function behind(change: (state: ReturnType<typeof windowFixture>) => void = () => undefined) {
    const state = asking("summary.command.asked", "Waiting for approval to run touch x");
    const selected = state.selected!;
    const { session, events, approvals } = selected;
    const at = selected.session.started + 366_500;
    const first = events.find(({ id }) => id === COMMAND)!;
    const command = "touch /srv/note.txt";
    const next: JournalEvent = {
      ...first,
      ...{ id: NEXT, seq: NEXT, at, call: "c-2" },
      detail: { ...first.detail, command } as JournalEvent["detail"],
      summary: `Ran ${command}`,
      summaryCode: {
        code: "summary.command.ran",
        args: { command, count: 0 },
        text: `Ran ${command}`,
      },
    };
    selected.events = [...events, next];
    selected.approvals = [{ ...approvals[0]!, id: "a-1", state: "pending", risk: [] }];
    selected.questions = [];
    selected.risk = [{ ...SIGNAL, at }];
    session.tool = "claude-code";
    session.now = { ...session.now!, activity: "approval", runs: [COMMAND, NEXT] };
    change(state);
    return mountSession(state);
  }
  const said = (view: ReturnType<typeof behind>) =>
    row(view.container, NEXT)!.querySelector(".session-event-summary")!.textContent;
  const risk = (view: ReturnType<typeof behind>) =>
    view.container.querySelector(".rk-row .rk-text")!.textContent;

  it("has not begun, and what it would do is not done", () => {
    const view = behind();
    expect(said(view)).toBe("Not run yet: touch /srv/note.txt");
    expect(risk(view)).toBe("Writes outside the repository: /srv/note.txt");
    view.language("ko");
    expect(said(view)).toBe("아직 실행 안 됨: touch /srv/note.txt");
  });

  it("the same behind a question", () => {
    const view = behind(({ selected }) => {
      const at = selected!.session.started + 366_400;
      selected!.approvals = [];
      selected!.questions = [{ ...QUESTION, session: selected!.session.id, asked: at }];
    });
    expect(said(view)).toBe("Not run yet: touch /srv/note.txt");
  });

  it("runs when the request is answered, for another agent and in another tool", () => {
    const running = "Running touch /srv/note.txt";
    const answered = behind(({ selected }) => {
      selected!.approvals = [{ ...selected!.approvals[0]!, state: "approved" }];
    });
    expect(said(answered)).toBe(running);
    // What a call that runs does is not done either: its end decides.
    expect(risk(answered)).toBe("Writes outside the repository: /srv/note.txt");
    answered.unmount();
    const other = behind(({ selected }) => {
      const next = selected!.events.find(({ id }) => id === NEXT)!;
      (next.detail as { subagent?: string }).subagent = "agent-7";
    });
    expect(said(other)).toBe(`Sub-agent: ${running}`);
    other.unmount();
    // Codex reports a command when it starts.
    expect(
      said(
        behind(({ selected }) => {
          selected!.session.tool = "codex";
        }),
      ),
    ).toBe(running);
  });

  it("is done once its end is told", () => {
    const view = behind(({ selected }) => {
      const now = selected!.session.now!;
      selected!.session.now = { ...now, runs: [] };
      selected!.approvals = [{ ...selected!.approvals[0]!, state: "approved" }];
    });
    expect(said(view)).toBe("Ran touch /srv/note.txt");
    expect(risk(view)).toMatch(/^Wrote outside the repo at .+: \/srv\/note\.txt$/);
  });
});

describe("section 5.5: what the page says it painted", () => {
  // jsdom lays nothing out: here every element counts as one that shows.
  const showsAll = () =>
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  afterEach(() => vi.restoreAllMocks());
  const last = async (state: ReturnType<typeof windowFixture>) => {
    const view = mountSession(state);
    await painted();
    const said = view.posted.flatMap((message) => (message.type === "rendered" ? [message] : []));
    view.unmount();
    return said.at(-1)?.last;
  };

  it("counts a call whose request stands for it as painted with that row", async () => {
    showsAll();
    const state = asking("summary.command.asked", "Waiting for approval to run touch x");
    // The host told the command after its request.
    state.selected!.events.find(({ id }) => id === COMMAND)!.seq = 60;
    expect(await last(state)).toBe(60);
  });

  it("counts what only the header, DOING or RISK say", async () => {
    showsAll();
    const state = windowFixture();
    const selected = state.selected!;
    selected.events = [
      ...selected.events,
      {
        ...selected.events[1]!,
        id: 70,
        seq: 70,
        kind: "model",
        detail: { kind: "model", from: null, to: "claude-opus-5-6", reason: null },
        call: null,
      },
    ];
    expect(await last(state)).toBe(70);
  });
});

describe("section 6.4: a command under a fact", () => {
  it("goes without its name only where the fact states it", () => {
    const state = asking("summary.command.ran", "Ran touch x");
    const selected = state.selected!;
    const at = selected.session.started + 366_000;
    const fact: Step = {
      ...selected.steps.at(-1)!,
      id: 900,
      at,
      kind: "progress",
      text: "You allowed it to run touch x",
      textCode: null,
      provenance: "fact",
      events: [REQUEST],
    };
    selected.steps = [...selected.steps, fact];
    const own = selected.events.find(({ id }) => id === COMMAND)!;
    own.step = 900;
    (own.detail as { exitCode: number | null }).exitCode = 0;
    const later: JournalEvent = {
      ...own,
      id: 60,
      seq: 60,
      at: at + 2000,
      call: "c-2",
      detail: {
        ...own.detail,
        command: "git log --oneline",
        exitCode: 128,
      } as JournalEvent["detail"],
      summary: "Ran git log --oneline (exit 128)",
      summaryCode: null,
    };
    selected.events = [...selected.events, later];
    const { container } = mountSession(state);
    const details = [...container.querySelectorAll(`[data-events~="60"] .session-command-detail`)];
    expect(details.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Exit 0/),
      expect.stringMatching(/^Ran git log --oneline.*Exit 128/),
    ]);
  });
});
