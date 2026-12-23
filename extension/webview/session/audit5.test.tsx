// @vitest-environment jsdom
// The session window after the fifth B15 audit (G8-UIPOL-7, G8-DESIGN-5): each finding the markup,
// the state or the stylesheets decide, at its cause. A stylesheet's winner for an element is read
// with the cascade of ./cascadeTest.ts, since jsdom applies no media query and lays nothing out.
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { HostView, SessionWindowState } from "../../src/shared/messages";
import type { Session } from "../../src/shared/journal";
import type { Approval } from "../../src/shared/session";
import { relativeCwd } from "../approval/model";
import { sheet, winner } from "./cascadeTest";
import { windowFixture } from "./fixture";
import { drawsMap } from "./LiveSession";
import { agentOf, groupCounts, liveCount, sessionTitle } from "./presentation";
import { FIT_STEPS, fitGroup } from "./SessionList";
import { mountSession } from "./testHarness";

const styles = sheet(
  "extension/webview/webview.css",
  "extension/webview/session/session.css",
  "extension/webview/session/runForm.css",
);

const KEYS = {
  approve: "Alt+A",
  deny: "Alt+D",
  send: "Ctrl+Enter",
  pause: "Alt+P",
  stop: "Alt+X",
  open: "Ctrl+L",
};

const coded = (code: string, args: Record<string, string> = {}, text = "") => ({
  code,
  args,
  text,
});

/** The words of the key hint bar, without the keys: `Approve`, `Send`, … */
function hints(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>("footer.session-keys > span:not(.session-keys-open)"),
  ).map((span) =>
    Array.from(span.childNodes)
      .filter((node) => node.nodeType === 3)
      .map((node) => node.textContent)
      .join(""),
  );
}

/** The window with `session` open beside an empty list, as a person or an unlinked session is. */
function openAlone(over: Partial<Session>, approvals: Approval[] = []): SessionWindowState {
  const state = windowFixture();
  state.sessions = [];
  state.selected = {
    ...state.selected!,
    session: { ...state.selected!.session, ...over },
    approvals,
    questions: [],
  };
  return state;
}

/** LEMON's session of MCP calls of no session (host/src/mcp/store.rs). */
const UNLINKED: Partial<Session> = {
  id: 40,
  actor: "other",
  tool: "mcp",
  title: "Unlinked MCP calls",
  state: "running",
  process: null,
  control: null,
};

function desktopHost(base: HostView, state: HostView["state"]): HostView {
  return {
    ...base,
    id: "desktop",
    label: "desktop",
    state,
    rttMs: state === "connected" ? 1 : null,
  };
}

describe("N5-P1-1 the second line of a row keeps the agent, the folder and the computer", () => {
  it("holds the meta alone, the folder cut only after its first letters", () => {
    const { container } = mountSession(windowFixture());
    for (const row of Array.from(container.querySelectorAll("[data-session-row]"))) {
      const sub = row.querySelector(".session-row-sub");
      if (!sub) continue;
      expect(sub.querySelector(".rk-mark, .session-count")).toBeNull();
    }
    const meta = container.querySelector<HTMLElement>(".session-row-meta")!;
    const [tool, folder, host] = Array.from(meta.children) as HTMLElement[];
    expect(winner(styles, tool!, "flex", 300)).toBe("0 0 auto");
    expect(winner(styles, host!, "flex", 300)).toBe("0 0 auto");
    expect(winner(styles, folder!, "flex", 300)).toBe("0 1 auto");
    expect(folder!.style.minWidth).toBe("8ch");
    // A folder shorter than the floor keeps its whole name.
    const state = windowFixture();
    state.workspaces[0]!.workspace = { ...state.workspaces[0]!.workspace, name: "api" };
    const short = mountSession(state);
    const shortFolder = short.container.querySelectorAll<HTMLElement>(
      ".session-row-meta > .session-row-workspace",
    )[0]!;
    expect(shortFolder.textContent).toBe("api");
    expect(shortFolder.style.minWidth).toBe("3ch");
  });
});

describe("N5-P1-2 the list does not say there is no session while one is open", () => {
  it("names the open session it does not list, in English and in Korean", () => {
    const view = mountSession(
      openAlone({ id: 41, actor: "person", tool: "person", title: "Your edits", process: null }),
    );
    const empty = view.container.querySelector(".session-list-empty")!;
    expect(empty.hasAttribute("data-open-unlisted")).toBe(true);
    expect(empty.querySelector("strong")?.textContent).toBe("No agent sessions in expense-cli yet");
    expect(empty.textContent).toContain(
      "Open now: Your edits. This list shows agent sessions only.",
    );
    expect(view.container.textContent).not.toMatch(/No sessions in/);
    view.language("ko");
    expect(empty.querySelector("strong")?.textContent).toBe(
      "expense-cli에 아직 에이전트 세션이 없습니다",
    );
    expect(empty.textContent).toContain(
      "지금 열린 세션: 직접 수정. 이 목록에는 에이전트 세션만 표시됩니다.",
    );
  });

  it("names the session of unlinked MCP calls in the person's language", () => {
    const view = mountSession(openAlone(UNLINKED));
    expect(view.container.querySelector(".session-list-empty")?.textContent).toContain(
      "Open now: Unlinked MCP calls.",
    );
    view.language("ko");
    expect(view.container.querySelector(".session-list-empty")?.textContent).toContain(
      "지금 열린 세션: 연결되지 않은 MCP 호출.",
    );
  });

  it("keeps the first-run words when nothing is open", () => {
    const state = windowFixture();
    state.sessions = [];
    state.selected = null;
    const { container } = mountSession(state);
    expect(container.querySelector(".session-list-empty strong")?.textContent).toBe(
      "No sessions in expense-cli yet",
    );
  });
});

describe("N5-P2-1, N4-P2-7 the Running heading counts every row it lists by its state", () => {
  /** The fixture with its running rows idle, paused and failed after the first. */
  function mixed(): SessionWindowState {
    const state = windowFixture();
    // One session of each state: the Run's second agent, whose turn is over, is left out.
    state.sessions = state.sessions.filter((row) => row.session.id !== 8);
    const running = state.sessions.filter((row) => row.group === "running");
    const set = (index: number, over: Partial<Session>) => {
      running[index]!.session = { ...running[index]!.session, ...over };
      running[index]!.pending = 0;
    };
    set(1, { state: "idle", process: null, now: null });
    set(2, { state: "paused", process: null, now: null });
    set(3, {
      state: "ended",
      ended: state.now - 60_000,
      process: { ...running[0]!.session.process!, state: "failed", exit: 1 },
    });
    return state;
  }

  it("writes what runs first, then each other state, in English and Korean", () => {
    const state = mixed();
    const running = state.sessions.filter((row) => row.group === "running");
    expect(liveCount(running)).toBe(1);
    expect(groupCounts(running)).toEqual({
      running: 1,
      done: 0,
      idle: 1,
      paused: 1,
      failed: 1,
      ended: 0,
    });
    const view = mountSession(state);
    const heading = view.container.querySelector<HTMLElement>(".session-group")!;
    expect(heading.textContent).toBe("RUNNING 1 · 1 IDLE · 1 PAUSED · 1 FAILED");
    expect(heading.title).toBe("RUNNING 1 · 1 IDLE · 1 PAUSED · 1 FAILED");
    expect(heading.getAttribute("data-others")).toBe("3");
    expect(heading.querySelector(".session-group-words")?.getAttribute("data-more")).toBe(
      " · 3 MORE",
    );
    view.language("ko");
    expect(heading.textContent).toBe("진행 중 1개 · 쉬는 중 1개 · 일시 중지 1개 · 실패 1개");
    expect(heading.querySelector(".session-group-words")?.getAttribute("data-more")).toBe(
      " · 그 외 3개",
    );
  });

  it("counts a turn that ended with its final message as done, the word of its chip (N5-P2-15)", () => {
    const state = mixed();
    const running = state.sessions.filter((row) => row.group === "running");
    running[1]!.session = {
      ...running[1]!.session,
      now: {
        ...state.selected!.session.now!,
        activity: "idle",
        text: coded("now.done", { text: "Shipped." }),
      },
    };
    const view = mountSession(state);
    expect(view.container.querySelector(".session-group")?.textContent).toBe(
      "RUNNING 1 · 1 DONE · 1 PAUSED · 1 FAILED",
    );
    view.language("ko");
    expect(view.container.querySelector(".session-group")?.textContent).toBe(
      "진행 중 1개 · 완료 1개 · 일시 중지 1개 · 실패 1개",
    );
  });

  it("folds the rows that do not run to one count when the heading does not fit, the details in its tooltip", () => {
    const view = mountSession(mixed());
    const heading = view.container.querySelector<HTMLElement>(".session-group")!;
    const words = heading.querySelector<HTMLElement>(".session-group-words")!;
    // The width each step leaves the words, against a room of 160 px.
    const width: Record<string, number> = { none: 300, rtt: 300, fold: 150, icon: 150, short: 90 };
    Object.defineProperty(words, "scrollWidth", {
      configurable: true,
      get: () => width[heading.getAttribute("data-fit") ?? "none"],
    });
    Object.defineProperty(words, "clientWidth", { configurable: true, value: 160 });
    fitGroup(heading);
    expect(heading.getAttribute("data-fit")).toBe("fold");
    expect(winner(styles, heading.querySelector(".session-group-others")!, "display", 300)).toBe(
      "none",
    );
    expect(
      winner(styles, heading.querySelector(".session-group-full")!, "display", 300),
    ).toBeNull();
    const after = Array.from(styles.cssRules).find(
      (rule): rule is CSSStyleRule =>
        rule instanceof CSSStyleRule &&
        rule.selectorText.includes('[data-fit="fold"]') &&
        rule.selectorText.includes(".session-group-words::after"),
    );
    expect(after?.style.getPropertyValue("content")).toBe("attr(data-more)");
    expect(heading.title).toContain("1 IDLE · 1 PAUSED · 1 FAILED");
    expect([...FIT_STEPS]).toEqual(["rtt", "fold", "icon", "short"]);
  });
});

describe("N3-P2-12, N5-P2-7 a computer's heading keeps RUNNING whole", () => {
  function onDesktop(): { state: SessionWindowState; desktop: () => HTMLElement } {
    const state = windowFixture();
    state.hosts.push(desktopHost(state.hosts[0]!, "connected"));
    const row = state.sessions[3]!;
    state.sessions[3] = {
      ...row,
      host: "desktop",
      pending: 0,
      session: { ...row.session, state: "idle", process: null, now: null },
    };
    return {
      state,
      desktop: () =>
        Array.from(document.querySelectorAll<HTMLElement>("h3.session-group-host"))[1]!,
    };
  }

  it("counts DESKTOP · 0 RUNNING with its idle row, and moves the round trip to the tooltip first", () => {
    const { state, desktop } = onDesktop();
    mountSession(state);
    const heading = desktop();
    expect(heading.querySelector(".session-group-words")?.textContent).toBe(
      "DESKTOP · 0 RUNNING · 1 IDLE",
    );
    expect(heading.querySelector(".session-group-words")?.getAttribute("data-short")).toBe(
      "DESKTOP · 0",
    );
    expect(heading.querySelector(".session-group-rtt")?.textContent).toBe(" · 1 ms");
    expect(heading.title).toBe("DESKTOP · 0 RUNNING · 1 IDLE · Connected · 1 ms");
    // The round trip is the first to go, at every step; the link's words go at `icon`.
    heading.setAttribute("data-fit", "rtt");
    expect(winner(styles, heading.querySelector(".session-group-rtt")!, "display", 300)).toBe(
      "none",
    );
    expect(
      winner(styles, heading.querySelector(".session-group-state")!, "display", 300),
    ).toBeNull();
    heading.setAttribute("data-fit", "icon");
    expect(winner(styles, heading.querySelector(".session-group-state")!, "display", 300)).toBe(
      "none",
    );
    expect(
      winner(styles, heading.querySelector(".session-group-full")!, "display", 300),
    ).toBeNull();
    heading.setAttribute("data-fit", "short");
    expect(winner(styles, heading.querySelector(".session-group-full")!, "display", 300)).toBe(
      "none",
    );
  });

  it("stops at the first step that fits", () => {
    const { state, desktop } = onDesktop();
    mountSession(state);
    const heading = desktop();
    const words = heading.querySelector<HTMLElement>(".session-group-words")!;
    const width: Record<string, number> = { none: 180, rtt: 140 };
    Object.defineProperty(words, "scrollWidth", {
      configurable: true,
      get: () => width[heading.getAttribute("data-fit") ?? "none"] ?? 100,
    });
    Object.defineProperty(words, "clientWidth", { configurable: true, value: 150 });
    fitGroup(heading);
    expect(heading.getAttribute("data-fit")).toBe("rtt");
  });
});

describe("N5-P2-2 the Deny footnote shows only where a message goes with Deny", () => {
  it("says it in Message mode, not in New task, and Deny takes no task text", () => {
    const view = mountSession(windowFixture(), { keys: KEYS });
    const note = () => view.container.querySelector(".ap-aside .ap-note")?.textContent ?? null;
    expect(note()).toBe("A message typed below goes with Deny.");
    view.key("newTask");
    expect(note()).toBeNull();
    const box = view.container.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    fireEvent.change(box, { target: { value: "Write a CSV export command" } });
    view.key("deny");
    const deny = view.posted.find((message) => message.type === "approve");
    expect(deny).toMatchObject({ decision: "deny" });
    expect(JSON.stringify(deny)).not.toContain("Write a CSV export command");
  });
});

describe("N5-P2-3 the key hints come from the controls on screen", () => {
  it("names Send, Pause and Stop of a running agent session, and Start in New task", () => {
    const view = mountSession(windowFixture(), { keys: KEYS });
    expect(hints(view.container)).toEqual(["Approve", "Deny", "Send", "Pause", "Stop"]);
    view.key("newTask");
    expect(hints(view.container)).toEqual(["Approve", "Deny", "Start", "Pause", "Stop"]);
  });

  it("gives a person's or an unlinked session Start and no Pause or Stop, and its keys do nothing", () => {
    const view = mountSession(
      openAlone({ id: 41, actor: "person", tool: "person", title: "Your edits", process: null }),
      { keys: KEYS },
    );
    expect(hints(view.container)).toEqual(["Start"]);
    expect(screen.queryByRole("button", { name: /^(Pause|Stop|Continue)/ })).toBeNull();
    view.key("pause");
    view.key("stop");
    expect(view.posted.filter((m) => ["pause", "continue", "interrupt"].includes(m.type))).toEqual(
      [],
    );
  });

  it("gives an ended session no Pause or Stop, since its header shows Resume", () => {
    const state = windowFixture();
    state.selected!.session = {
      ...state.selected!.session,
      state: "ended",
      ended: state.now - 5_000,
      process: null,
    };
    state.selected!.approvals = [];
    const view = mountSession(state, { keys: KEYS });
    expect(hints(view.container)).toEqual(["Send"]);
    expect(screen.getByRole("button", { name: /Resume/ })).toBeTruthy();
  });

  it("names no submit key for a Cursor session, which has no submit button", () => {
    const state = windowFixture();
    state.selected!.session = { ...state.selected!.session, tool: "cursor", actor: "cursor" };
    state.selected!.approvals = [];
    const view = mountSession(state, { keys: KEYS });
    expect(hints(view.container)).not.toContain("Send");
  });
});

describe("N5-P2-4, K4-3 the header of the unlinked session", () => {
  const approval = (state: SessionWindowState, tool: Approval["tool"]): Approval => ({
    ...state.selected!.approvals[0]!,
    session: 40,
    tool,
  });

  it("names the agent of its request, or Unknown agent, and its title in the person's language", () => {
    const base = windowFixture();
    const view = mountSession(openAlone(UNLINKED, [approval(base, "codex")]));
    const header = () => view.container.querySelector<HTMLElement>(".session-live-header")!;
    expect(header().querySelector("h1")?.textContent).toBe("Unlinked MCP calls");
    expect(header().textContent).toContain("Codex");
    expect(header().textContent).not.toMatch(/\bAgent\b/);
    view.language("ko");
    expect(header().querySelector("h1")?.textContent).toBe("연결되지 않은 MCP 호출");
    // Its row, once listed while the request waits, is marked and named the same way.
    const listed = openAlone(UNLINKED, [approval(base, "codex")]);
    listed.sessions = [
      { host: "local", session: listed.selected!.session, pending: 1, group: "running" },
    ];
    const row = mountSession(listed).container.querySelector("[data-session-row]")!;
    expect(row.querySelector(".session-row-meta")?.firstElementChild?.textContent).toBe("Codex");
    expect(row.querySelector(".session-row-head strong")?.textContent).toBe("Unlinked MCP calls");
    const none = mountSession(openAlone(UNLINKED));
    expect(none.container.querySelector(".session-live-header")?.textContent).toContain(
      "Unknown agent",
    );
  });

  it("is decided by agentOf and sessionTitle", () => {
    const session = { id: 40, actor: "other", tool: "mcp", title: "Unlinked MCP calls" } as Session;
    expect(agentOf(session)).toBe("unknown");
    expect(agentOf({ ...session, actor: "claude-code", tool: "claude-code" })).toBe("claude-code");
    expect(sessionTitle(session)).toBe("Unlinked MCP calls");
    expect(sessionTitle({ ...session, actor: "claude-code" })).toBe("Unlinked MCP calls");
  });
});

describe("N5-P2-5 the approval card's working directory is relative to the workspace", () => {
  it("leaves the root out and writes a folder under it from the root", () => {
    const state = windowFixture();
    const card = state.selected!.approvals[0]!;
    state.selected!.approvals = [{ ...card, detail: { ...card.detail, cwd: "/expense-cli" } }];
    const view = mountSession(state);
    expect(view.container.querySelector(".ap-cwd")).toBeNull();
    state.selected!.approvals = [{ ...card, detail: { ...card.detail, cwd: "/expense-cli/src" } }];
    view.update({ ...state });
    expect(view.container.querySelector(".ap-cwd")?.textContent).toBe("in src");
    state.selected!.approvals = [{ ...card, detail: { ...card.detail, cwd: "/tmp/scratch" } }];
    view.update({ ...state });
    expect(view.container.querySelector(".ap-cwd")?.textContent).toBe("in /tmp/scratch");
  });

  it("reads Windows paths and a root with a trailing separator", () => {
    expect(relativeCwd("C:\\work\\shop-api", "C:\\work\\shop-api\\")).toBeNull();
    expect(relativeCwd("C:\\work\\shop-api\\src\\api", "C:\\work\\shop-api")).toBe("src\\api");
    expect(relativeCwd("/work/shop-api-old", "/work/shop-api")).toBe("/work/shop-api-old");
    expect(relativeCwd(undefined, "/work")).toBeNull();
    expect(relativeCwd("/work/a", undefined)).toBe("/work/a");
  });
});

describe("N5-P2-15 one word for a finished turn", () => {
  it("writes Done on the chip when the turn is done, and Idle when it is idle", () => {
    const state = windowFixture();
    state.selected!.approvals = [];
    state.selected!.session = {
      ...state.selected!.session,
      state: "idle",
      process: null,
      now: {
        ...state.selected!.session.now!,
        activity: "idle",
        text: coded("now.done", { text: "All 43 tests pass." }),
      },
    };
    state.sessions[0] = { ...state.sessions[0]!, pending: 0, session: state.selected!.session };
    const view = mountSession(state);
    const chip = () =>
      view.container.querySelector<HTMLElement>(".session-live-header .session-state-chip")!;
    expect(chip().textContent).toBe("Done");
    expect(chip().className).toContain("session-state-done");
    expect(chip().querySelector(".codicon-check")).toBeTruthy();
    view.language("ko");
    expect(chip().textContent).toBe("완료");
    view.language("en");
    state.selected!.session = {
      ...state.selected!.session,
      now: { ...state.selected!.session.now!, text: coded("now.idle") },
    };
    view.update({ ...state });
    expect(chip().textContent).toBe("Idle");
  });
});

describe("N4-P2-34 Show on map only where the map draws a file", () => {
  it("is offered for the fixture's map, not for one still read or with no source file", () => {
    const state = windowFixture();
    const graph = state.miniMap!.graph;
    expect(drawsMap(graph)).toBe(true);
    expect(drawsMap({ ...graph, indexing: { done: 1, total: 4 } } as typeof graph)).toBe(false);
    const noSource = {
      ...graph,
      nodes: graph.nodes.map((node) => ({ ...node, level: "other" as const })),
    };
    expect(drawsMap(noSource)).toBe(false);
    expect(drawsMap(null)).toBe(false);
    const view = mountSession(state);
    expect(screen.queryByRole("button", { name: "Show on map" })).toBeTruthy();
    state.miniMap = { ...state.miniMap!, graph: noSource };
    view.update({ ...state });
    expect(screen.queryByRole("button", { name: "Show on map" })).toBeNull();
  });
});

describe("N-P2-3 a timeline of no episode shows its events, not a fold alone", () => {
  it("lists the events of the unlinked session as rows, and folds only those that repeat the header", () => {
    const state = openAlone(UNLINKED);
    const selected = state.selected!;
    selected.events = selected.events.map((event) => ({ ...event, episode: null }));
    selected.episodes = [];
    selected.steps = [];
    const loud = selected.events.filter(
      (event) => !["session", "model", "usage", "risk", "telemetry"].includes(event.detail.kind),
    );
    const quiet = selected.events.length - loud.length;
    expect(loud.length).toBeGreaterThan(0);
    selected.editingNow = { ...selected.editingNow!, episode: null };
    const view = mountSession(state);
    const timeline = view.container.querySelector(".session-timeline")!;
    const rows = timeline.querySelectorAll(":scope .session-events > li");
    // The edit the host names is a row of its own among them, and not listed a second time.
    expect(timeline.querySelectorAll("[data-editing]").length).toBe(1);
    expect(rows.length + 1).toBe(selected.events.length);
    const fold = timeline.querySelector("details.session-unassigned");
    if (quiet > 0) expect(fold?.hasAttribute("data-said")).toBe(true);
    else expect(fold).toBeNull();
    // With no event that repeats the header, there is no fold at all.
    selected.events = loud;
    view.update({ ...state });
    expect(view.container.querySelector(".session-timeline details.session-unassigned")).toBeNull();
    expect(view.container.querySelectorAll(".session-timeline .session-events > li").length).toBe(
      loud.length - 1,
    );
  });
});
