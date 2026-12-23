// @vitest-environment jsdom
// What the session window says of a session and how it holds together in small places
// (docs/extension.md sections 6.3 to 6.5 and 6.10): one state in every place, a session that could
// not be read, a cut paste, the reply written once, the list's marks, the key hint bar, the Stop
// menu, the folded events, the WHY line. Layout itself is measured in the VS Code suites; here its
// rules are read from the stylesheets.
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { JournalEvent, Session } from "../../src/shared/journal";
import type { HostView, SessionWindowState } from "../../src/shared/messages";
import type { ApprovalRule, RiskSignal } from "../../src/shared/session";
import { RulesList } from "../approval/RulesList";
import { eventsText } from "../remote/presentation";
import { RiskChips } from "../risk/RiskChips";
import { keepNames } from "../risk/RiskList";
import { StepList } from "../steps/StepList";
import { windowFixture as sharedFixture } from "./fixture";
import { mountSession } from "./testHarness";
import {
  doingNow,
  eventWords,
  firstParagraph,
  rowOutcome,
  sessionControls,
  stateOf,
} from "./presentation";
import { fitState } from "./SessionList";

const KEYS = {
  approve: "Alt+A",
  deny: "Alt+D",
  send: "Ctrl+Enter",
  pause: "Alt+P",
  stop: "Alt+X",
  newTask: "Alt+N",
  previousSession: "Alt+Up",
  nextSession: "Alt+Down",
  map: "Alt+M",
  nextArea: "F6",
  retry: "Alt+R",
};
/** The fixture's own objects are shared by every call: each test changes a copy. */
const windowFixture = () => structuredClone(sharedFixture());
const css = (path: string) =>
  readFileSync(`extension/webview/${path}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** The declarations of every rule that names exactly `selector` in its list. */
function declarations(sheet: string, selector: string): string {
  const out: string[] = [];
  for (const [, selectors, body] of sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (selectors!.split(/,(?![^(]*\))/).some((item) => item.trim() === selector)) out.push(body!);
  return out.join("\n");
}
const webview = css("webview.css");

/** The fixture without its waiting request and the process that waited, its session changed by `over`. */
function quiet(over: Partial<Session> = {}): SessionWindowState {
  const state = windowFixture();
  const selected = state.selected!;
  selected.approvals = [];
  Object.assign(selected.session, { process: null }, over);
  const row = state.sessions.find((item) => item.session.id === selected.session.id)!;
  row.session = selected.session;
  row.pending = 0;
  return state;
}
const now = (code: string, activity: string, text = "") =>
  ({
    ...windowFixture().selected!.session.now!,
    activity,
    text: { code, args: { text }, text },
  }) as Session["now"];
const failed = {
  state: "ended",
  ended: windowFixture().now - 60_000,
  process: {
    state: "failed",
    error: { code: "session.error.exited", args: { tool: "Claude Code", code: 1 }, text: "" },
  },
  now: now("now.ended", "ended"),
} as unknown as Partial<Session>;
const ended = {
  state: "ended",
  ended: windowFixture().now - 60_000,
  verification: { state: "none", checks: [] },
  now: now("now.ended", "ended"),
} as unknown as Partial<Session>;
const done = {
  state: "idle",
  control: "driven",
  verification: { state: "none", checks: [] },
  now: now("now.done", "idle", "Added the limits."),
} as unknown as Partial<Session>;

const field = (root: HTMLElement) =>
  root.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
const doingOf = (root: HTMLElement) => root.querySelector(".session-now dd")!.textContent;
const chipOf = (root: HTMLElement) => root.querySelector(".session-state-chip")!.textContent;
const buttons = (root: HTMLElement) =>
  Array.from(
    root.querySelectorAll(".session-live-controls :is(button, summary):not([role=menuitem])"),
    (item) => item.textContent!.replace(/(Alt|Ctrl)\+.*/, ""),
  ).filter((text) => /Pause|Continue|Stop|Resume/.test(text));
const hints = (root: HTMLElement) =>
  Array.from(root.querySelectorAll(".session-keys > span"), (item) =>
    item.textContent!.replace(/^(?:(?:Alt|Ctrl)\+(?:Enter|Up|Down|[A-Z](?![a-z]))|F6)+/, ""),
  );

describe("the composer, the chip, DOING and the buttons say one state (N6-P2-8)", () => {
  it("of a failed session", () => {
    const { container } = mountSession(quiet(failed));
    expect(chipOf(container)).toBe("Failed");
    expect(doingOf(container)).toBe("Failed");
    expect(field(container).placeholder).toBe(
      "Continue this session. Claude Code starts again with your message.",
    );
    expect(buttons(container)).toEqual(["Resume session"]);
  });

  it("of an ended session", () => {
    const { container } = mountSession(quiet(ended));
    expect([chipOf(container), doingOf(container)]).toEqual(["Ended", "Ended"]);
    expect(field(container).placeholder).toMatch(/^Continue this session\./);
    expect(buttons(container)).toEqual(["Resume session"]);
  });

  it("of a done session, on this computer and on desktop: no turn to pause, the session to end", () => {
    const { container } = mountSession(quiet(done));
    expect([chipOf(container), doingOf(container)]).toEqual(["Done", "Done: Added the limits."]);
    expect(field(container).placeholder).toBe(
      "Write the next message. Claude Code starts a new turn with it.",
    );
    expect(buttons(container)).toEqual(["Stop"]);
    const menu = container.querySelector(".session-stop [role=menu]")!;
    expect(menu.textContent).toBe("End session");

    const state = quiet(done);
    state.selected!.host = "desktop";
    state.sessions[0]!.host = "desktop";
    state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "connected" });
    const desktop = mountSession(state);
    expect(buttons(desktop.container)).toEqual(["Stop"]);
    expect(field(desktop.container).placeholder).toBe(
      "Write the next message. Claude Code on desktop starts a new turn with it.",
    );
  });

  it("of a paused one and of one that runs", () => {
    const paused = mountSession(quiet({ state: "paused", now: now("now.paused", "paused") }));
    expect(field(paused.container).placeholder).toBe(
      "Write a message. Claude Code continues with it.",
    );
    expect(buttons(paused.container)).toEqual(["Continue", "Stop"]);
    paused.unmount();
    const running = mountSession(quiet({ state: "running", control: "driven" }));
    expect(field(running.container).placeholder).toMatch(/^Steer Claude Code\./);
    expect(buttons(running.container)).toEqual(["Pause", "Stop"]);
  });

  it("in Korean, with the particle of the agent's name", () => {
    const view = mountSession(quiet(failed));
    view.language("ko");
    expect(field(view.container).placeholder).toBe(
      "이 세션을 이어 가세요. 메시지를 보내면 Claude Code가 다시 시작합니다.",
    );
  });
});

describe("a session that is over waits for nothing, whatever its last record says", () => {
  const stale = { ...ended, now: now("now.approvalRun", "approval") } as Partial<Session>;
  it("in the chip, DOING, the row and the buttons", () => {
    const state = quiet(stale);
    const session = state.selected!.session;
    mountSession(state);
    expect(stateOf(session, 1)).toBe("ended");
    expect(doingNow(session, state.now)).toBe("Ended");
    expect(rowOutcome({ ...state.sessions[0]!, pending: 1 }, state.now).text).toBe("Ended 1m ago");
    expect(rowOutcome({ ...state.sessions[0]!, group: "recent" }, state.now).text).toBe("Ended");
    expect(sessionControls(session, 1)).toEqual({
      hold: null,
      stop: false,
      turn: false,
      resume: true,
    });
    session.process = { state: "interrupted" } as Session["process"];
    session.state = "running";
    expect(stateOf(session)).toBe("ended");
  });
});

describe("a session that could not be read (S13)", () => {
  /** By default the host said why; `silent` when it did not answer at all. */
  function unreadable(silent = false): SessionWindowState {
    const state = windowFixture();
    const { session, host } = state.selected!;
    state.selected = null;
    state.unreadable = {
      host,
      session: session.id,
      title: session.title,
      reason: silent ? "The LEMON host did not answer." : "The journal could not be read.",
      ...(silent ? { silent: true as const } : {}),
    };
    return state;
  }
  const start = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Start/ });

  it("is named with its reason and read again on Try again; a new task can still start", () => {
    const view = mountSession(unreadable());
    const notice = screen.getByRole("region", {
      name: "Add monthly budget limits could not be shown.",
    });
    expect(notice.textContent).toContain("The journal could not be read.");
    expect(view.container.querySelector("[aria-current] strong")?.textContent).toBe(
      "Add monthly budget limits",
    );
    fireEvent.click(within(notice).getByRole("button", { name: "Try again" }));
    expect(view.posted).toContainEqual({ type: "readSession", host: "local", session: 1 });
    fireEvent.click(within(notice).getByRole("button", { name: "Show log" }));
    expect(view.posted).toContainEqual({ type: "showLog" });
    fireEvent.change(field(view.container), { target: { value: "Another task" } });
    fireEvent.click(screen.getByRole("button", { name: /^Start/ }));
    expect(view.posted).toContainEqual(expect.objectContaining({ type: "start" }));
  });

  it("offers no Start while its host does not answer, and keeps what was typed", () => {
    const view = mountSession(unreadable(true), { keys: KEYS });
    fireEvent.change(field(view.container), { target: { value: "Another task" } });
    expect(start().disabled).toBe(true);
    fireEvent.submit(view.container.querySelector("form.session-composer")!);
    expect(view.posted.filter((message) => message.type === "start")).toEqual([]);
    expect(view.container.querySelector(".session-composer-off")?.textContent).toBe(
      "Sending is off until the LEMON host answers. What you type stays here.",
    );
    expect(hints(view.container)).not.toContain("Start");
    // The host answers again: the session still cannot be read, a new task can start.
    view.update(unreadable());
    expect(field(view.container).value).toBe("Another task");
    expect(start().disabled).toBe(false);
    expect(hints(view.container)).toContain("Start");
  });

  it("starts a task on this computer while desktop does not answer for its session", () => {
    const state = unreadable(true);
    state.unreadable!.host = "desktop";
    const view = mountSession(state);
    fireEvent.change(field(view.container), { target: { value: "Another task" } });
    expect(start().disabled).toBe(false);
  });

  it("leaves the side column to the folder: the small map draws no path of it", () => {
    const drawn = (root: HTMLElement) =>
      root.querySelectorAll(
        ".session-context :is(.lm-edge-path, .lm-mstep, .codicon-edit, .codicon-eye, .lm-mini-cap)",
      ).length;
    expect(drawn(mountSession(windowFixture()).container)).toBeGreaterThan(0);
    cleanup();
    const { container } = mountSession(unreadable());
    expect(container.querySelectorAll(".session-context [data-node]").length).toBeGreaterThan(0);
    expect(drawn(container)).toBe(0);
  });

  it("goes when the session came", () => {
    const view = mountSession(unreadable());
    view.update(windowFixture());
    expect(view.container.querySelector(".session-unreadable")).toBeNull();
    expect(view.container.querySelector("h1")?.textContent).toBe("Add monthly budget limits");
  });
});

describe("a paste that does not fit (N4)", () => {
  const paste = (area: HTMLTextAreaElement, text: string) => {
    fireEvent.paste(area, { clipboardData: { getData: () => text } });
    // What the browser does with it: the field's maxlength keeps the first characters.
    const room = area.maxLength - area.value.length;
    const kept = text.replace(/\r\n/g, "\n").slice(0, room);
    fireEvent.change(area, { target: { value: area.value + kept } });
  };
  const said = (root: HTMLElement) => root.querySelector(".session-composer [role=alert]");

  it("is said with how much was left out, before it is sent", () => {
    const { container } = mountSession(quiet());
    paste(field(container), "x".repeat(20_000));
    expect(said(container)).toBeNull();
    fireEvent.change(field(container), { target: { value: "" } });
    paste(field(container), `${"line\r\n".repeat(4_000)}${"tail".repeat(100)}`);
    expect(field(container).value).toHaveLength(20_000);
    expect(said(container)?.textContent).toBe(
      "The paste was cut: 400 characters did not fit. A message holds 20,000.",
    );
    expect(field(container).getAttribute("aria-describedby")).toBe(said(container)!.id);
    // It stays while those words do, also after an edit elsewhere, and goes with them.
    fireEvent.change(field(container), { target: { value: field(container).value.slice(5) } });
    expect(said(container)).not.toBeNull();
    fireEvent.change(field(container), { target: { value: "Something else" } });
    expect(said(container)).toBeNull();
  });

  it("into a full field is said too", () => {
    const { container } = mountSession(quiet());
    fireEvent.change(field(container), { target: { value: "y".repeat(20_000) } });
    paste(field(container), "z");
    expect(said(container)?.textContent).toMatch(/^The paste was cut: 1 character did not fit\./);
  });

  it("a text that came back over the limit says by how much", () => {
    const { container } = mountSession(quiet());
    fireEvent.change(field(container), { target: { value: "y".repeat(20_012) } });
    expect(said(container)?.textContent).toMatch(/^Too long to send by 12 characters\./);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Send/ }).disabled).toBe(true);
  });
});

it("names this computer in the desktop select as the New Run form does", () => {
  const state = windowFixture();
  state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "connected" });
  const view = mountSession(state, { keys: KEYS });
  view.key("newTask");
  const options = within(screen.getByRole("combobox", { name: "Host" })).getAllByRole("option");
  expect(options.map((item) => item.textContent)).toEqual(["This computer", "New task on desktop"]);
});

describe("an event's words are written once", () => {
  const reply = (text: string, summary = `Replied: ${text.slice(0, 131)}…`) =>
    ({
      ...windowFixture().selected!.events[0]!,
      summary,
      summaryCode: null,
      detail: { kind: "message", text, phase: null },
    }) as JournalEvent;
  const text = `Added the monthly limits. ${"They are read when an expense is added. ".repeat(12)}\n\nRun npm test.`;

  it("a long reply is its whole text after `Replied:`, not its start and then the whole", () => {
    expect(eventWords(reply(text))).toEqual({ summary: `Replied: ${text}`, text: null });
    const state = quiet(done);
    state.selected!.events.push({ ...reply(text), id: 900, seq: 900, step: null });
    const { container } = mountSession(state);
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    const row = container.querySelector("[data-event-id='900']")!;
    expect(row.textContent!.split("Added the monthly limits.")).toHaveLength(2);
  });

  it("a summary in other words keeps the text under it, one that holds it does not", () => {
    expect(eventWords(reply("All tests pass.", "Reported the result")).text).toBe(
      "All tests pass.",
    );
    expect(eventWords(reply("All  tests\npass.", "Said: All tests pass.")).text).toBeNull();
  });
});

it("a note of the header keeps its icon beside the first line of its words", () => {
  const state = quiet({
    process: {
      state: "running",
      notice: { code: "session.notice.noTools", args: {}, text: "LEMON tools are not available" },
    } as unknown as Session["process"],
  });
  const note = mountSession(state).container.querySelector("[data-note=notice]")!;
  expect(note.children).toHaveLength(2);
  expect(note.lastElementChild!.textContent).not.toBe("");
  const rule = declarations(webview, `.${note.classList[note.classList.length - 1]}`);
  expect(rule).toMatch(/display:\s*flex/);
  expect(rule).not.toMatch(/flex-wrap/);
});

describe("the list", () => {
  it("keeps the marks at the end of a state that is cut anyway (N6-P2-1)", () => {
    const line = document.createElement("span");
    line.innerHTML = '<span><span class="session-ellipsis">x</span></span>';
    const words = line.querySelector(".session-ellipsis")!;
    const size = (scroll: number, client: number) => {
      Object.defineProperty(words, "scrollWidth", { configurable: true, value: scroll });
      Object.defineProperty(words, "clientWidth", { configurable: true, value: client });
    };
    size(300, 200);
    fitState(line);
    expect(line.getAttribute("data-fit")).toBe("cut");
    size(150, 150);
    fitState(line);
    expect(line.hasAttribute("data-fit")).toBe(false);
    expect(declarations(webview, '.session-row-state[data-fit="cut"]')).toMatch(/nowrap/);
  });

  it("does not fold one other state to `2 MORE` (N6-P2-2)", () => {
    const more = (states: Partial<Session>[]) => {
      const state = quiet(states[0]);
      const first = state.sessions[0]!;
      state.sessions = states.map((over, index) => ({
        ...first,
        group: "running",
        session: { ...first.session, ...over, id: index + 1 },
      }));
      const view = mountSession(state);
      const words = view.container.querySelector<HTMLElement>(".session-group-words")!;
      const text = words.dataset.more;
      view.unmount();
      return text;
    };
    expect(more([ended, ended])).toBe(" · 2 ENDED");
    expect(more([ended, done])).toBe(" · 2 MORE");
  });
});

describe("why Send is off (N6-P2-9)", () => {
  it("stands under the field in the secondary color, not in the placeholder", () => {
    const state = quiet({ state: "running" });
    state.selected!.host = "desktop";
    state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "lost" });
    const { container } = mountSession(state);
    const off = container.querySelector(".session-composer-off")!;
    expect(off.textContent).toBe("Sending is off until desktop is back. What you type stays here.");
    expect(off.classList.contains("session-meta")).toBe(true);
    expect(field(container).placeholder).not.toContain("off");
    expect(field(container).getAttribute("aria-describedby")).toBe(off.id);
  });

  it("has one focus border: the box's for its text, a control's own (N6-P2-14)", () => {
    expect(webview).not.toMatch(/\.session-composer:focus-within/);
    expect(declarations(webview, ".session-composer:has(textarea:focus)")).toMatch(/border-color/);
    expect(
      declarations(webview, ".session-window .session-composer textarea:focus-visible"),
    ).toMatch(/outline:\s*none/);
    const form = css("session/runForm.css");
    expect(form).not.toMatch(/\.session-run-form:focus-within/);
    expect(declarations(form, ".session-run-form :is(input, select)")).toMatch(/height:/);
  });
});

describe("the key hint bar (N6-P2-10)", () => {
  const lost = () => {
    const state = windowFixture();
    state.selected!.host = "desktop";
    state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "lost" });
    return state;
  };

  it("names no key of a button that is off while desktop does not answer", () => {
    const view = mountSession(windowFixture(), { keys: KEYS });
    expect(hints(view.container)).toEqual(expect.arrayContaining(["Approve", "Deny", "Send"]));
    view.unmount();
    const shown = hints(mountSession(lost(), { keys: KEYS }).container);
    for (const off of ["Approve", "Deny", "Send", "Start", "Pause", "Stop"])
      expect(shown).not.toContain(off);
    expect(shown).toContain("New task");
  });

  it("names no key of what the map page covers: Approve and Deny ask in the quick pick, the others do nothing", () => {
    const state = windowFixture();
    state.mapPage = {
      now: state.now,
      host: "local",
      workspace: state.workspaces[0]!.workspace,
      ...state.miniMap!,
      selected: null,
      node: null,
      toggles: { path: true, checks: false, decisions: false },
      activity: "today",
    };
    const view = mountSession(state, { keys: KEYS });
    view.key("map");
    const shown = hints(view.container);
    for (const gone of ["Approve", "Deny", "Send", "Pause", "Stop", "Map"])
      expect(shown).not.toContain(gone);
    const before = view.posted.length;
    for (const key of ["approve", "deny", "pause", "stop"] as const) view.key(key);
    // Nothing is decided unseen (section 8.5).
    expect(view.posted.slice(before).filter((message) => message.type !== "rendered")).toEqual([
      { type: "command", command: "lemon.approve" },
      { type: "command", command: "lemon.deny" },
    ]);
  });

  it("names Stop only while there is a turn its key stops", () => {
    expect(hints(mountSession(quiet(done), { keys: KEYS }).container)).not.toContain("Stop");
  });
});

it("the Stop menu has the shape of the Always allow menu, End session in the danger color (N6-P2-11)", () => {
  const { container } = mountSession(quiet({ state: "running", control: "driven" }));
  const details = container.querySelector<HTMLDetailsElement>(".session-stop")!;
  const summary = details.querySelector("summary")!;
  fireEvent.click(summary);
  const items = Array.from(details.querySelectorAll<HTMLElement>("[role=menu] > [role=menuitem]"));
  expect(items.map((item) => item.textContent)).toEqual(["Stop this turn", "End session"]);
  expect(items.map((item) => item.classList.contains("session-stop-end"))).toEqual([false, true]);
  // jsdom has no popovers: it takes the open layer for a hidden one, which nothing can focus.
  details.querySelector("[popover]")!.removeAttribute("popover");
  fireEvent.keyDown(summary, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(items[0]!, { key: "ArrowUp" });
  expect(document.activeElement).toBe(items[1]);
  const item = declarations(webview, ".session-stop > .session-popup-content > button");
  expect(item).toMatch(/border:\s*0/);
  expect(item).toMatch(/background:\s*transparent/);
});

describe("small words", () => {
  const signal = {
    id: "package",
    kind: "dependencies",
    severity: "warn",
    text: {
      code: "risk.dependencies.two",
      args: { file: "package.json", other: "package-lock.json" },
      text: "",
    },
    command: "npm install date-fns@4",
    path: null,
  } as unknown as RiskSignal;

  it("a file name and a short command stay on one line, with the particle after them (N6-P2-5)", () => {
    const kept = (text: string, of = signal) => {
      const { container } = render(<p>{keepNames(text, of)}</p>);
      expect(container.textContent).toBe(text);
      return Array.from(container.querySelectorAll(".rk-keep"), (item) => item.textContent);
    };
    expect(kept("Changes package.json and package-lock.json, declined")).toEqual([
      "package.json",
      "package-lock.json,",
    ]);
    expect(kept("package.json과 package-lock.json을 바꿈")).toEqual([
      "package.json과",
      "package-lock.json을",
    ]);
    expect(kept("Network command: npm install date-fns@4")).toEqual(["npm install date-fns@4"]);
    expect(kept("Ran x", { ...signal, command: "x".repeat(41) })).toEqual([]);
    expect(css("risk/risk.css")).toMatch(/\.rk-clear \.rk-text \{[^}]*text-wrap:\s*balance/);
  });

  it("the agents of a rule are in one order, whichever rule came first (N6-P2-15)", () => {
    const rule = (agent: string, id: string) =>
      ({
        id,
        workspace: "w1",
        agent,
        toolName: "Bash",
        match: { commandPrefix: ["npm", "test"] },
        session: null,
        risk: [],
        created: 1,
        seq: 1,
      }) as ApprovalRule;
    mountSession(windowFixture()).unmount();
    const { container } = render(
      <RulesList
        rules={[rule("codex", "r-1"), rule("claude-code", "r-2")]}
        host="local"
        onMessage={() => undefined}
      />,
    );
    expect(container.textContent).toContain("Claude Code, Codex");
  });

  it("CONNECTION opens its line with a capital, and WHERE has the same dot in both languages", () => {
    const view = mountSession(quiet());
    const host = {
      ...windowFixture().hosts[0]!,
      state: "connected",
      events: { received: 3, waiting: false, last: windowFixture().now },
    } as HostView;
    expect(eventsText(host)).toMatch(/^All 3 received, last /);
    const where = () => view.container.querySelectorAll(".session-now dd")[2]!.textContent;
    const english = where()!.includes(" · ");
    view.language("ko");
    expect(where()!.includes(" · ")).toBe(english);
  });

  it("the approve note takes the whole line from the left (N6-P2-13)", () => {
    const rule = declarations(css("remote/remote.css"), ".ap-aside:has(> .rm-uncertain)");
    expect(rule).toMatch(/flex:\s*1 0 100%/);
    expect(rule).toMatch(/margin-inline-start:\s*0/);
  });
});

it("the fixture gives the model the window it has", () => {
  expect(windowFixture().selected!.usage!.contextWindow).toBe(1_000_000);
});

it("every box that scrolls holds what is absolute in it, so the page never grows by it", () => {
  for (const box of [
    ".session-main",
    ".session-context",
    ".session-list-body",
    ".session-timeline",
    ".session-outbox",
    ".session-unreadable",
  ]) {
    expect(declarations(webview, box), box).toMatch(/overflow:\s*auto/);
    expect(declarations(webview, box), box).toMatch(/position:\s*relative/);
  }
  expect(declarations(css("session/runForm.css"), ".session-run-form")).toMatch(
    /position:\s*relative/,
  );
});

it("a title's line is high enough for the tails of its letters", () => {
  const height = Number(
    declarations(webview, ".session-window h1").match(/line-height:\s*([\d.]+)/)![1],
  );
  expect(height).toBeGreaterThanOrEqual(1.4);
});

it("a risk chip in an event's row does not push its words below its time and icon", () => {
  for (const [sheet, selector] of [
    [webview, ".session-events > li"],
    [css("steps/steps.css"), ".lm-step"],
    [css("steps/steps.css"), ".lm-step-events > ul > li"],
  ] as const)
    expect(declarations(sheet, selector), selector).toMatch(/align-items:\s*baseline/);
});

describe("the number of a session's Run", () => {
  const run = "cr-a9eff6b38133455a";
  const where = (state: SessionWindowState) =>
    mountSession(state).container.querySelector(".session-meta-where")!.textContent;
  it("is written, never its ID", () => {
    expect(where({ ...quiet({ run, control: "driven" }), runNumbers: { [run]: 1 } })).toContain(
      "Isolated Run #1",
    );
    expect(where(quiet({ run, control: "driven" }))).toMatch(/^Isolated Run(?! #)/);
  });
});

it("the row of a Run says its title in plain words, as every row does", () => {
  const state = quiet();
  const row = state.sessions[0]!;
  row.session = { ...row.session, run: "cr-1" };
  state.runs = [{ host: "local", run: "cr-1", number: 7, title: "**Fix** the `CSV` import" }];
  const { container } = mountSession(state);
  expect(container.querySelector(".session-list-body strong")!.textContent).toBe(
    "Run #7 · Fix the CSV import",
  );
});

describe("CHANGES", () => {
  it("says what became of a file (S9)", () => {
    const state = quiet();
    state.selected!.changes = [
      { path: "a.ts", tree: "", added: 3, removed: 0, status: "added" },
      { path: "b.ts", tree: "", added: 1, removed: 2, status: "modified" },
      { path: "c.ts", tree: "", added: 0, removed: 9, status: "deleted" },
      { path: "d.ts", tree: "", added: 4, removed: 0, status: "renamed" },
      // Edited again after it was made, and before it was deleted: every line counts, as in Changes.
      { path: "e.ts", tree: "", added: 30, removed: 12, status: "added" },
      { path: "f.ts", tree: "", added: 2, removed: 11, status: "deleted" },
    ];
    const { container } = mountSession(state);
    expect(
      Array.from(container.querySelectorAll(".session-changes li"), (item) => item.textContent),
    ).toEqual([
      "a.ts+3new",
      "b.ts+1−2",
      "c.ts−9deleted",
      "d.tsrenamed",
      "e.ts+30 −12new",
      "f.ts+2 −11deleted",
    ]);
  });
});

describe("the events folded under a step", () => {
  it("have the columns of the steps: the time where it changes, the icon, the words", () => {
    const [first] = windowFixture().selected!.events;
    const event = (id: number, at: number, detail: object, summary: string) =>
      ({ ...first!, id, seq: id, at, step: 1, detail, summary, summaryCode: null }) as JournalEvent;
    const step = { ...windowFixture().selected!.steps[0]!, id: 1, at: 2_000 };
    const { container } = render(
      <StepList
        steps={[step]}
        started={0}
        events={[
          event(1, 2_000, { kind: "approval" }, "Run npm test"),
          event(2, 2_400, { kind: "command" }, "Ran npm test"),
        ]}
        renderEvent={(item) => <div>{item.summary}</div>}
      />,
    );
    const rows = Array.from(container.querySelectorAll(".lm-step-events li"));
    expect(rows.map((row) => Array.from(row.children, (cell) => cell.tagName))).toEqual([
      ["TIME", "SPAN", "DIV"],
      ["TIME", "SPAN", "DIV"],
    ]);
    expect(rows[1]!.querySelector(".codicon")!.className).toContain("codicon-terminal");
    expect(rows[1]!.querySelector("time")!.className).toContain("lm-step-time-same");
    expect(declarations(css("steps/steps.css"), ".lm-step-events > ul > li")).toMatch(
      /grid-template-columns:\s*3\.5em 1\.4em minmax\(0, 1fr\)/,
    );
  });
});

it("a risk mark in the row of an event is no row of its own: it is never put in the time column", () => {
  const { container } = mountSession(windowFixture());
  fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
  const marks = Array.from(container.querySelectorAll(".session-events .rk-item"));
  expect(marks.length).toBeGreaterThan(0);
  const {
    risk,
    events,
    steps: [first],
  } = windowFixture().selected!;
  const step = { ...first!, events: events.map(({ id }) => id) };
  const steps = render(
    <StepList
      steps={[step]}
      started={0}
      events={events.map((event) => ({ ...event, step: step.id }))}
      renderEvent={() => <RiskChips signals={risk} />}
    />,
  );
  const folded = Array.from(steps.container.querySelectorAll(".lm-step-events .rk-item"));
  expect(folded.length).toBeGreaterThan(0);
  const columns = ["webview.css", "steps/steps.css"]
    .flatMap((path) => Array.from(css(path).matchAll(/([^{}]+)\{([^{}]*)\}/g)))
    .filter(([, , body]) => body!.includes("grid-template-columns"))
    .map(([, selector]) => selector!.trim());
  for (const item of [...marks, ...folded]) {
    expect(columns.filter((selector) => item.matches(selector))).toEqual([]);
  }
  expect(declarations(webview, ".session-event-summary + .rk-chips")).toContain(
    "margin-inline-start: 8px",
  );
  expect(marks[0]!.closest(".session-event-summary + .rk-chips")).not.toBeNull();
});

describe("the WHY line", () => {
  const diff =
    "diff --git a/bin/orders.js b/bin/orders.js\n@@ -1,3 +1,4 @@\n-const a = 1;\n+const a = 2;";

  it("quotes the first paragraph of an instruction, never a diff or a code block", () => {
    expect(firstParagraph("Add a limit.")).toBe("Add a limit.");
    expect(firstParagraph("Merge both\nsides.\n\nKeep the tests.")).toBe("Merge both sides.");
    expect(firstParagraph(`Merge both.\n${diff}`)).toBe("Merge both.");
    expect(firstParagraph("Fix this:\n```js\nconst a = 1;\n```\nand test it.")).toBe("Fix this:");
    expect(firstParagraph("```\nTypeError\n```\nWhy does this fail?")).toBe("Why does this fail?");
    expect(firstParagraph("~~~~\n```\na\n```\n~~~~\n결제 재시도를 고쳐 주세요.")).toBe(
      "결제 재시도를 고쳐 주세요.",
    );
    expect(firstParagraph("```\nonly code\n```")).toBeNull();
    expect(firstParagraph("- one\n--- two")).toBe("one");
  });

  function asked(text: string): SessionWindowState {
    const state = quiet();
    const selected = state.selected!;
    for (const event of selected.events)
      if (event.detail.kind === "prompt") event.detail.text = text;
    selected.session.now!.why = {
      text: { code: "now.prompt", args: { text }, text },
      provenance: "fact",
      step: null,
    };
    return state;
  }
  const line = (root: HTMLElement) => root.querySelectorAll<HTMLElement>(".session-now-text")[1]!;

  it("keeps the whole instruction in its tooltip and in the timeline when it quotes a part", () => {
    const text = `Both agents changed bin/orders.js.\n\n${diff}`;
    const { container } = mountSession(asked(text));
    expect(line(container).textContent).toContain("Both agents changed bin/orders.js.");
    expect(line(container).textContent).not.toContain("@@");
    expect(line(container).title).toContain("+const a = 2;");
    expect(container.querySelector(".session-instruction")?.textContent).toBe(text);
  });

  it("does not write a short one twice", () => {
    const { container } = mountSession(asked("Add a limit."));
    expect(line(container).textContent).toContain("Add a limit.");
    expect(container.querySelector(".session-instruction")).toBeNull();
  });

  it("calls the prompt of a sub-agent's session the sub-agent's, never the person's", () => {
    for (const code of ["now.subagentPrompt", "steps.unverified", "steps.unverifiedUntold"]) {
      const state = asked("Read the tests.");
      const selected = state.selected!;
      for (const episode of selected.episodes) episode.subagent = true;
      selected.steps = [];
      selected.session.now!.why!.text.code = code as "now.prompt";
      const { container } = mountSession(state);
      expect(line(container).textContent, code).toContain(
        "Prompt to the sub-agent: “Read the tests.”",
      );
      expect(container.textContent, code).toContain("Prompt to the sub-agent at ");
      expect(container.textContent, code).not.toContain("Your prompt");
      cleanup();
    }
  });

  it("shows two rows at most, as DOING does", () => {
    const rule = declarations(webview, ".session-now-text");
    expect(rule).toMatch(/-webkit-line-clamp:\s*2/);
    expect(rule).toMatch(/overflow:\s*hidden/);
  });
});

describe("a one-line text says plain words", () => {
  const said = "**Done.** Updated [README.md](/var/tmp/run/README.md) and `a_b.ts`";
  const words = "Updated README.md and a_b.ts";

  it("in DOING, the row, the title, a step and the plan", () => {
    const state = quiet({ ...done, title: "# Fix `a_b.ts`", now: now("now.done", "idle", said) });
    const step = state.selected!.steps.find((item) => item.kind === "next")!;
    Object.assign(step, { text: `1. ${said}`, textCode: null });
    state.selected!.session.plan![0]!.text = "Read **storage**";
    const { container } = mountSession(state);
    expect(doingOf(container)).toBe(`Done: ${words}`);
    const row = container.querySelector("[aria-current]")!;
    expect(row.querySelector("strong")!.textContent).toBe("Fix a_b.ts");
    expect(row.querySelector(".session-row-state")!.textContent).toContain(`Done: ${words}`);
    expect(container.querySelector("h1")!.textContent).toBe("Fix a_b.ts");
    expect(screen.getByText(`Done. ${words}`)).toBeTruthy();
    expect(container.querySelector(".lm-plan-text")!.textContent).toBe("Read storage");
  });

  it("in WHY, whose tooltip and timeline keep the instruction as it was written", () => {
    const state = quiet();
    const text = "Fix [the loader](src/a_b.ts) *now*";
    for (const event of state.selected!.events)
      if (event.detail.kind === "prompt") event.detail.text = text;
    const line = { code: "now.prompt", args: { text }, text };
    state.selected!.session.now!.why = { text: line, provenance: "fact", step: null };
    const { container } = mountSession(state);
    const why = container.querySelectorAll<HTMLElement>(".session-now-text")[1]!;
    expect(why.textContent).toBe("Your prompt: “Fix the loader now”");
    expect(why.title).toBe(`Your prompt: “${text}”`);
    expect(container.querySelector(".session-instruction")?.textContent).toBe(text);
  });

  it("while an agent's own reason has no code, and a command keeps its stars", () => {
    const state = quiet({ state: "running" });
    state.selected!.session.now = {
      ...now("now.command", "command")!,
      command: "npm test -- **/*.ts",
      why: {
        text: { code: "", args: {}, text: "Keep **cents** as integers" },
        provenance: "claim",
        step: null,
      },
    };
    const { container } = mountSession(state);
    const lines = container.querySelectorAll(".session-now-text");
    expect(lines[0]!.textContent).toMatch(/^Running npm test -- \*\*\/\*\.ts for \d+ s$/);
    expect(lines[1]!.textContent).toBe("Keep cents as integers");
  });
});

describe("a request a rule answered is no row beside the call it let through", () => {
  /** One edit after the other under a rule for edits, and what the page shows of it. */
  function edits(count: number, { steps }: { steps: boolean }): SessionWindowState {
    const state = quiet();
    const selected = state.selected!;
    const prompt = selected.events.find((event) => event.detail.kind === "prompt")!;
    const step = selected.steps[0]!;
    const text = "Allowed by rule: Edits in **";
    const one = (id: number, fields: object) =>
      ({ ...prompt, id, seq: id, at: prompt.at + id, step: null, ...fields }) as JournalEvent;
    selected.events = [prompt];
    for (let index = 0; index < count; index++) {
      const call = `toolu_${index}`;
      selected.events.push(
        one(900 + index * 2, {
          call,
          kind: "approval",
          summary: text,
          summaryCode: {
            code: "approval.event.rule",
            args: {
              match: { code: "approval.match.edit", args: { path: "**" }, text: "Edits in **" },
            },
            text,
          },
          detail: { kind: "approval", approval: call, phase: "decided", decision: "allow" },
        }),
        one(901 + index * 2, {
          call,
          kind: "edit",
          files: [`src/${index}.ts`],
          summary: `Edited src/${index}.ts`,
          summaryCode: null,
          detail: {
            ...{ kind: "edit", path: `src/${index}.ts`, tree: "", created: false },
            ...{ added: 1, removed: 0, version: 50 + index },
          },
        }),
      );
    }
    // The rule's one row of the prompt stands before the first edit; a later step takes the rest.
    selected.steps = steps
      ? [
          {
            ...step,
            ...{ id: 70, kind: "progress", provenance: "fact", at: prompt.at + 900 },
            ...{ text, textCode: null, events: [900] },
          },
        ]
      : [];
    selected.editingNow = null;
    return state;
  }
  const rows = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>(".session-timeline li")]
      .filter((row) => !row.closest("details:not([open])"))
      .map((row) => row.textContent ?? "");

  it("says the rule once and lists each edit, with a step and before one", () => {
    const withStep = mountSession(edits(3, { steps: true }));
    const said = rows(withStep.container);
    expect(said.filter((text) => text.includes("Allowed by rule"))).toHaveLength(1);
    for (const index of [0, 1, 2])
      expect(
        said.some((text) => text.includes(`src/${index}.ts`) || text.includes(`${index}.ts`)),
      ).toBe(true);
    withStep.unmount();
    const none = mountSession(edits(3, { steps: false }));
    expect(rows(none.container).filter((text) => text.includes("Allowed by rule"))).toEqual([]);
    expect(rows(none.container)).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    expect(rows(none.container).filter((text) => text.includes("Allowed by rule"))).toHaveLength(3);
  });
});

describe("telemetry and token counts are never rows of the timeline", () => {
  function only(details: object[]): SessionWindowState {
    const state = quiet();
    const selected = state.selected!;
    const prompt = selected.events.find((event) => event.detail.kind === "prompt")!;
    selected.steps = [];
    selected.editingNow = null;
    selected.events = [
      prompt,
      ...details.map(
        (detail, index) =>
          ({
            ...prompt,
            id: 800 + index,
            seq: 800 + index,
            at: prompt.at + 1_000,
            step: null,
            summary: "Telemetry: hook_execution_start",
            summaryCode: null,
            detail,
          }) as JournalEvent,
      ),
    ];
    return state;
  }
  const quietOnes = [
    { kind: "telemetry", name: "hook_execution_start" },
    { kind: "usage", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, model: null },
  ];

  it("also in an episode with nothing else, which keeps its heading and prompt", () => {
    const { container } = mountSession(only(quietOnes));
    expect(container.querySelector(".session-episode > summary")?.textContent).toMatch(
      /^Your prompt at/,
    );
    expect(container.querySelector(".session-instruction")).not.toBeNull();
    expect(
      container.querySelector(".session-timeline .session-episode > .session-events"),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    expect(container.querySelector("[data-event-id='800']")).not.toBeNull();
  });

  // The first minute of every quick start: hooks and settings report before the agent does anything.
  it.each(["with", "without"])(
    "from the first moment: ten of them, then a pending approval and no step, %s a prompt yet",
    (prompted) => {
      const names = ["hook_registered", "managed_settings_resolved", "hook_execution_start"];
      const state = only(
        Array.from({ length: 10 }, (_, index) => ({ kind: "telemetry", name: names[index % 3] })),
      );
      const selected = state.selected!;
      selected.approvals = windowFixture().selected!.approvals;
      if (prompted === "without") {
        selected.episodes = [];
        selected.events = selected.events
          .filter((event) => event.detail.kind === "telemetry")
          .map((event) => ({ ...event, episode: null }));
      }
      const { container } = mountSession(state);
      const timeline = container.querySelector<HTMLElement>(".session-timeline")!;
      // What a closed fold holds is not on screen.
      const onScreen = Array.from(timeline.querySelectorAll("[data-event-id]")).filter(
        (row) => !row.closest("details:not([open])"),
      );
      expect(onScreen).toEqual([]);
      expect(timeline.querySelector(".session-instruction") !== null).toBe(prompted === "with");
      expect(screen.getByRole("button", { name: /^Approve/ })).toHaveProperty("disabled", false);
      fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
      expect(timeline.textContent!.split("Telemetry: hook_execution_start")).toHaveLength(11);
    },
  );

  it("while another new event still shows at once", () => {
    const { container } = mountSession(
      only([...quietOnes, { kind: "message", text: "Reading the code.", phase: "commentary" }]),
    );
    const rows = container.querySelectorAll(".session-episode > .session-events > li");
    expect(Array.from(rows, (row) => row.getAttribute("data-event-id"))).toEqual(["802"]);
  });
});
