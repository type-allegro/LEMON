// @vitest-environment jsdom
// The session window after the fourth B15 audit (G8-UIPOL-6): each finding the markup, the state
// or the stylesheets decide, at its cause. A stylesheet's winner for an element is read with the
// cascade of ./cascadeTest.ts, since jsdom applies no media query and lays nothing out.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ApprovalRule, Process } from "../../src/shared/session";
import type { HostView, SessionRow, SessionWindowState } from "../../src/shared/messages";
import { ApprovalCard } from "../approval/ApprovalCard";
import { RulesList, groupRules } from "../approval/RulesList";
import { setCatalog } from "../l10n";
import { UsagePanel } from "../usage/UsagePanel";
import { sheet, winner } from "./cascadeTest";
import { windowFixture } from "./fixture";
import { liveCount, rowAge } from "./presentation";
import { fitGroup } from "./SessionList";
import { mountSession } from "./testHarness";

const styles = sheet(
  "extension/webview/webview.css",
  "extension/webview/session/session.css",
  "extension/webview/session/runForm.css",
);

// The catalog the extension sends, merged from every area, for components drawn on their own.
const merge = (files: Record<string, Record<string, string>>) =>
  Object.assign({}, ...Object.values(files)) as Record<string, string>;
const catalogs = {
  en: merge(
    import.meta.glob<Record<string, string>>("../l10n/*.en.json", {
      eager: true,
      import: "default",
    }),
  ),
  ko: merge(
    import.meta.glob<Record<string, string>>("../l10n/*.ko.json", {
      eager: true,
      import: "default",
    }),
  ),
};

const coded = (code: string, args: Record<string, string> = {}) => ({ code, args, text: "" });

/** The process of a driven session, for the states only a process has (waiting, failed). */
const PROCESS: Process = {
  mode: "direct",
  cwd: "/expense-cli",
  state: "running",
  turn: "turn-3",
  pid: 4242,
  paused: false,
  tools: { edit: "allow", bash: "ask", web: "ask" },
  model: "claude-sonnet-5",
  started: 0,
  ended: null,
  exit: null,
  error: null,
};

const SELECTED = "Add monthly budget limits";
const README = "Shorter README examples";

/** The row of the session titled `title`. */
function rowOf(container: HTMLElement, title: string): HTMLElement {
  const row = Array.from(container.querySelectorAll<HTMLElement>("[data-session-row]")).find(
    (item) => item.querySelector(".session-row-head strong")?.textContent === title,
  );
  expect(row, title).toBeTruthy();
  return row!;
}

const stateWords = (row: HTMLElement) =>
  row.querySelector(".session-row-detail .session-ellipsis")?.textContent;

const chip = (container: HTMLElement) =>
  container.querySelector(".session-live-header .session-state-chip")?.textContent;

/** The live window whose selected session waits on one question and no approval. */
function asking(): SessionWindowState {
  const state = windowFixture();
  state.selected = {
    ...state.selected!,
    approvals: [],
    questions: [
      {
        id: "q-1",
        session: state.selected!.session.id,
        episode: 14,
        question: "Should a limit reset on the 1st of the month or 30 days after it was set?",
        options: [],
        default: null,
        why: null,
        key: null,
        state: "pending",
        answer: null,
        option: null,
        decision: null,
        seq: 31,
      },
    ],
  };
  return state;
}

function desktopHost(base: HostView, state: HostView["state"]): HostView {
  return {
    ...base,
    id: "desktop",
    label: "desktop",
    state,
    rttMs: state === "connected" ? 23 : null,
  };
}

describe("N4-P2-14 one wording per state, on every screen", () => {
  it("writes `Waiting for approval` in the header chip and on the row, and in the filter", () => {
    const view = mountSession(windowFixture());
    expect(chip(view.container)).toBe("Waiting for approval");
    expect(stateWords(rowOf(view.container, SELECTED))).toBe("Waiting for approval");
    fireEvent.click(screen.getByRole("button", { name: "Session filters" }));
    const filter = screen.getByRole("combobox", { name: /^State/ }) as HTMLSelectElement;
    const options = Array.from(filter.options).map((option) => option.textContent);
    expect(options).toContain("Waiting for approval");
    expect(options).not.toContain("Waiting for you");
    view.language("ko");
    expect(chip(view.container)).toBe("승인 대기 중");
    expect(stateWords(rowOf(view.container, SELECTED))).toBe("승인 대기 중");
  });

  it("writes `Waiting for your answer` in the header chip, on the row and in the filter, which finds it", () => {
    const state = asking();
    const view = mountSession(state);
    expect(chip(view.container)).toBe("Waiting for your answer");
    expect(view.container.querySelector(".session-state-chip .codicon-question")).toBeTruthy();
    expect(stateWords(rowOf(view.container, SELECTED))).toBe("Waiting for your answer");
    fireEvent.click(screen.getByRole("button", { name: "Session filters" }));
    const filter = screen.getByRole("combobox", { name: /^State/ }) as HTMLSelectElement;
    fireEvent.change(filter, { target: { value: "question" } });
    expect(Array.from(filter.selectedOptions).map((option) => option.textContent)).toEqual([
      "Waiting for your answer",
    ]);
    const titles = Array.from(
      view.container.querySelectorAll("[data-session-row] .session-row-head strong"),
    ).map((title) => title.textContent);
    expect(titles).toEqual([SELECTED]);
    view.language("ko");
    expect(chip(view.container)).toBe("답변 대기 중");
  });

  it("reads `Waiting for your answer` in the chip of a session whose now record asks, with no request loaded", () => {
    const state = windowFixture();
    state.selected = {
      ...state.selected!,
      approvals: [],
      session: {
        ...state.selected!.session,
        process: { ...PROCESS, state: "waiting" },
        now: { ...state.selected!.session.now!, activity: "question" },
      },
    };
    const view = mountSession(state);
    expect(chip(view.container)).toBe("Waiting for your answer");
  });

  it("writes `Last known: waiting for your answer` while desktop does not answer", () => {
    const state = asking();
    state.hosts.push(desktopHost(state.hosts[0]!, "lost"));
    state.selected = { ...state.selected!, host: "desktop" };
    state.sessions[0] = { ...state.sessions[0]!, host: "desktop" };
    const view = mountSession(state);
    expect(chip(view.container)).toBe("Last known: waiting for your answer");
    view.language("ko");
    expect(chip(view.container)).toBe("마지막 상태: 답변 대기 중");
  });

  it("K4-7 says idle as `쉬는 중` in Korean, on the row and in the chip", () => {
    const state = windowFixture();
    const readme = state.sessions.find((row) => row.session.title === README)!;
    readme.session = {
      ...readme.session,
      state: "idle",
      now: { ...readme.session.now!, activity: "idle", text: coded("now.idle") },
    };
    const view = mountSession(state);
    expect(stateWords(rowOf(view.container, README))).toBe("Idle");
    view.language("ko");
    expect(stateWords(rowOf(view.container, README))).toBe("쉬는 중");
    expect(catalogs.ko["session.state.idle"]).toBe("쉬는 중");
    expect(catalogs.ko["session.lastKnown.idle"]).toBe("마지막 상태: 쉬는 중");
  });
});

describe("N4-P2-1 the state line has the row's whole width", () => {
  it("puts the risk mark and the count after the state's words, on a line of their own when they do not fit", () => {
    const state = asking();
    state.sessions[0] = { ...state.sessions[0]!, pending: 1 };
    const { container } = mountSession(state);
    const row = rowOf(container, SELECTED);
    const stateLine = row.querySelector(".session-row-state")!;
    expect(Array.from(stateLine.children).map((child) => child.className.split(" ")[0])).toEqual([
      "session-row-detail",
      "session-row-flags",
    ]);
    const flags = stateLine.querySelector(".session-row-flags")!;
    expect(Array.from(flags.children).map((child) => child.className.split(" ")[0])).toEqual([
      "rk-mark",
      "session-count",
    ]);
    const detail = row.querySelector(".session-row-detail")!;
    // The state line holds the icon and the words only, so nothing cuts `Waiting for your answer`.
    expect(Array.from(detail.children).map((child) => child.className.split(" ")[0])).toEqual([
      "codicon",
      "session-ellipsis",
    ]);
    expect(detail.textContent).toBe("Waiting for your answer");
    // The mark and the count wrap under the words rather than cut them: a wrapping line whose
    // words may take its whole width, and marks that keep theirs.
    expect(winner(styles, stateLine, "display", 1600)).toBe("flex");
    expect(winner(styles, stateLine, "flex-wrap", 1600)).toBe("wrap");
    expect(winner(styles, detail, "max-width", 1600)).toBe("100%");
    // jsdom writes `flex: none` as `0 0 auto`.
    expect(winner(styles, flags, "flex", 1600)).toBe("0 0 auto");
  });
});

describe("N3-P1-5 a row's time and the header's elapsed time are one scale", () => {
  it("counts a session under RUNNING from its start to its end, as the header does", () => {
    const now = Date.UTC(2026, 11, 22, 15, 0, 0);
    // Failed 8 s ago after 6 min 4 s: the header says `6m 4s`, the row `6m`, not `8s`.
    const failed = { started: now - 372_000, ended: now - 8_000 };
    expect(rowAge(failed, now, "running")).toBe("6m");
    // A running one, its time so far.
    expect(rowAge({ started: now - 45_000, ended: null }, now, "running")).toBe("45s");
    expect(rowAge({ started: now - 3 * 3_600_000, ended: null }, now, "running")).toBe("3 h");
    // Under RECENT the time is when it ended.
    expect(rowAge({ started: now - 3_600_000, ended: now - 120_000 }, now, "recent")).toBe("2m");
  });

  it("draws the failed row's time from its start in the list", () => {
    const state = windowFixture();
    const row = state.sessions.find((item) => item.session.title === README)!;
    row.session = {
      ...row.session,
      state: "ended",
      started: state.now - 372_000,
      ended: state.now - 8_000,
      process: { ...PROCESS, state: "failed", exit: 1 },
    };
    const { container } = mountSession(state);
    expect(rowOf(container, README).querySelector("time")?.textContent).toBe("6m");
  });
});

describe("N4-P2-7 RUNNING counts what the status bar counts", () => {
  it("counts the sessions that have not ended, and lists a fresh finish under it all the same", () => {
    const state = windowFixture();
    const readme = state.sessions.find((row) => row.session.title === README)!;
    readme.session = { ...readme.session, state: "ended", ended: state.now - 60_000 };
    // extension/src/statusbar.ts: rows of the running group whose session runs.
    const statusBar = (rows: SessionRow[]) =>
      rows.filter((row) => row.group === "running" && row.session.state === "running").length;
    expect(liveCount(state.sessions)).toBe(statusBar(state.sessions));
    expect(liveCount(state.sessions)).toBe(3);
    const view = mountSession(state);
    const heading = view.container.querySelector(".session-group")!;
    // The rows it lists that do not run are counted as what they are (N5-P2-1).
    expect(heading.textContent).toBe("RUNNING 3 · 1 DONE · 1 ENDED");
    // The ended session is still in the group, saying it ended.
    expect(rowOf(view.container, README).closest("section")?.querySelector(".session-group")).toBe(
      heading,
    );
    view.unmount();
    state.hosts.push(desktopHost(state.hosts[0]!, "connected"));
    const byHost = mountSession(state);
    expect(byHost.container.querySelector(".session-group-full")?.textContent).toBe(
      "THIS COMPUTER · 3 RUNNING",
    );
    expect(byHost.container.querySelector(".session-group-words")?.textContent).toBe(
      "THIS COMPUTER · 3 RUNNING · 1 DONE · 1 ENDED",
    );
  });
});

describe("N3-P2-12 a computer's heading keeps each part on one line", () => {
  it("keeps the words and the link state on one line each, and shows `DESKTOP · 1` when the words do not fit", () => {
    const state = windowFixture();
    state.hosts.push(desktopHost(state.hosts[0]!, "connected"));
    state.sessions[3] = { ...state.sessions[3]!, host: "desktop" };
    const { container } = mountSession(state);
    const desktop = Array.from(
      container.querySelectorAll<HTMLElement>("h3.session-group-host"),
    )[1]!;
    const words = desktop.querySelector<HTMLElement>(".session-group-words")!;
    expect(words.textContent).toBe("DESKTOP · 1 RUNNING");
    expect(words.getAttribute("data-short")).toBe("DESKTOP · 1");
    expect(desktop.getAttribute("title")).toBe("DESKTOP · 1 RUNNING · Connected · 23 ms");
    expect(winner(styles, words, "white-space", 300)).toBe("nowrap");
    expect(winner(styles, desktop.querySelector(".session-group-link")!, "white-space", 300)).toBe(
      "nowrap",
    );
    // Wide enough: the full words.
    const box = (scroll: number, client: number) => {
      Object.defineProperty(words, "scrollWidth", { configurable: true, value: scroll });
      Object.defineProperty(words, "clientWidth", { configurable: true, value: client });
    };
    box(140, 140);
    fitGroup(desktop);
    expect(desktop.hasAttribute("data-fit")).toBe(false);
    expect(
      winner(styles, desktop.querySelector(".session-group-full")!, "display", 300),
    ).toBeNull();
    // Too narrow: the short words, drawn by the stylesheet in the full words' place.
    box(140, 90);
    fitGroup(desktop);
    expect(desktop.getAttribute("data-fit")).toBe("short");
    expect(winner(styles, desktop.querySelector(".session-group-full")!, "display", 300)).toBe(
      "none",
    );
    const after = Array.from(styles.cssRules).find(
      (rule): rule is CSSStyleRule =>
        rule instanceof CSSStyleRule &&
        rule.selectorText.includes('[data-fit="short"] .session-group-words::after'),
    );
    expect(after?.style.getPropertyValue("content")).toBe("attr(data-short)");
    // Wide again: the full words come back.
    box(140, 200);
    fitGroup(desktop);
    expect(desktop.hasAttribute("data-fit")).toBe(false);
  });

  it("has a short form in Korean too", () => {
    expect(catalogs.ko["session.desktopGroupShort"]).toBe("데스크톱 · {count}");
    expect(catalogs.ko["session.localGroupShort"]).toBe("이 컴퓨터 · {count}");
  });
});

describe("N4-P2-11 the list drawer closes with an X, as the Context drawer does", () => {
  it("shows the X only where the list is an open drawer, and the X closes it", () => {
    const view = mountSession(windowFixture());
    const list = view.container.querySelector("aside.session-list") as HTMLElement;
    const close = within(list).getByRole("button", { name: "Dismiss" });
    // A column at 1600 and 900 px: no X.
    for (const width of [1600, 900]) expect(winner(styles, close, "display", width)).toBe("none");
    const header = view.container.querySelector(".session-mobile-header") as HTMLElement;
    fireEvent.click(within(header).getByRole("button", { name: "Sessions" }));
    expect(list.className).toContain("session-list-open");
    expect(winner(styles, close, "display", 684)).toBe("inline-flex");
    // The rail's X is the same button.
    const railClose = view.container.querySelector("button.session-context-close")!;
    expect(close.className.replace("session-list-close", "")).toBe(
      railClose.className.replace(/session-context-toggle session-context-close/, ""),
    );
    fireEvent.click(close);
    expect(list.className).not.toContain("session-list-open");
  });
});

describe("N4-P2-15 the docked New Run form ends the timeline on a rule", () => {
  it("draws a top border over the bottom area while the form is docked, and none over the composer", () => {
    const view = mountSession(windowFixture());
    const bottom = () => view.container.querySelector(".session-bottom") as HTMLElement;
    expect(bottom().className).toBe("session-bottom");
    expect(winner(styles, bottom(), "border-block-start", 1600)).toBeNull();
    view.signal({ type: "focus", target: "newRun" });
    expect(screen.getByRole("form", { name: "New Run" }).closest(".session-bottom")).toBe(bottom());
    expect(bottom().className).toBe("session-bottom session-bottom-form");
    expect(winner(styles, bottom(), "border-block-start", 1600)).toMatch(/^1px solid var\(/);
    expect(winner(styles, bottom(), "box-shadow", 1600)).toContain("--vscode-scrollbar-shadow");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(bottom().className).toBe("session-bottom");
  });
});

describe("N3-P2-20 step 2 of the first run says what the map in the rail holds", () => {
  it("counts the files and modules of a map with no entry point instead of saying a map will appear", () => {
    const state = windowFixture("first");
    state.start = {
      ...state.start!,
      mapSummary: { entry: null, modules: 3, files: 12, updated: state.now },
    };
    const view = mountSession(state);
    const step = screen.getByRole("heading", { name: "Look at the map" }).parentElement!;
    expect(step.querySelector("p")?.textContent).toBe(
      "LEMON read 12 files and found 3 modules. While an agent works, the map lights up the file it edits and the files it reads.",
    );
    expect(step.textContent).not.toContain("The code flow map will appear here.");
    view.language("ko");
    expect(
      screen.getByRole("heading", { name: "맵 살펴보기" }).parentElement!.querySelector("p")
        ?.textContent,
    ).toMatch(/^LEMON이 파일 12개를 읽어 모듈 3개를 찾았습니다\. /);
  });

  it("says a map will appear only while there is none", () => {
    const state = windowFixture("first");
    state.start = {
      ...state.start!,
      mapSummary: { entry: null, modules: 0, files: 0, updated: state.now },
    };
    mountSession(state);
    const step = screen.getByRole("heading", { name: "Look at the map" }).parentElement!;
    expect(step.querySelector("p")?.textContent).toBe("The code flow map will appear here.");
  });
});

describe("N4-P2-16 the rule form says nothing of Deny", () => {
  it("hides `A message typed below goes with Deny.` while the rule form stands in for Approve and Deny", () => {
    setCatalog("en", catalogs.en, {});
    const approval = windowFixture().selected!.approvals[0]!;
    const desktop = { ...approval, host: "desktop" };
    render(
      <ApprovalCard
        approval={desktop}
        now={approval.requested + 42_000}
        composerText="Use v3"
        onMessage={() => undefined}
      />,
    );
    expect(screen.getByText("A message typed below goes with Deny.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More choices" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit rule…" }));
    expect(screen.getByRole("form", { name: "Rule" })).toBeTruthy();
    expect(screen.queryByText("A message typed below goes with Deny.")).toBeNull();
    // Where the answer goes still applies to `Save rule and approve`.
    expect(screen.getByText("Answered on desktop as if you were there.")).toBeTruthy();
  });

  it("says nothing under the rule form of a local request", () => {
    setCatalog("en", catalogs.en, {});
    const approval = windowFixture().selected!.approvals[0]!;
    render(
      <ApprovalCard
        approval={approval}
        now={approval.requested + 42_000}
        composerText="Use v3"
        onMessage={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "More choices" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit rule…" }));
    const card = screen.getByRole("form", { name: "Rule" }).closest(".ap-card")!;
    expect(card.querySelector(".ap-note")).toBeNull();
    expect(card.textContent).not.toContain("goes with Deny");
  });
});

/** A rule of the workspace, as the host stores it. */
function rule(id: string, over: Partial<ApprovalRule>): ApprovalRule {
  return {
    id,
    workspace: "w-1",
    agent: "*",
    toolName: "Bash",
    match: { commandPrefix: ["npm", "test"] },
    session: null,
    risk: [],
    created: 1,
    seq: 1,
    ...over,
  };
}

describe("N3-P2-21 each default rule is listed once", () => {
  const defaults = [
    rule("r-1", { agent: "claude-code", toolName: "Bash", match: { readOnly: true }, created: 1 }),
    rule("r-2", {
      agent: "claude-code",
      toolName: "Bash",
      match: { lemonNotes: true },
      created: 2,
    }),
    rule("r-3", { agent: "codex", toolName: "command", match: { readOnly: true }, created: 3 }),
    rule("r-4", { agent: "codex", toolName: "command", match: { lemonNotes: true }, created: 4 }),
  ] as ApprovalRule[];

  it("reads Claude Code's `Bash` rule and Codex's `command` rule with one match as one row", () => {
    expect(groupRules(defaults).map((group) => group.map((item) => item.id))).toEqual([
      ["r-1", "r-3"],
      ["r-2", "r-4"],
    ]);
    // An edit rule is not a command rule.
    expect(
      groupRules([
        rule("e-1", { toolName: "Edit", match: { pathGlob: "src/**" } }),
        rule("e-2", { toolName: "Bash", match: { pathGlob: "src/**" }, created: 2 }),
      ]),
    ).toHaveLength(2);
  });

  it("draws one row each in the rules list, in English and in Korean (K4-5)", () => {
    setCatalog("en", catalogs.en, {});
    const { container, unmount } = render(
      <RulesList rules={defaults} host="local" onMessage={() => undefined} />,
    );
    const names = () =>
      Array.from(container.querySelectorAll(".ap-rule-row")).map(
        (row) => row.querySelector(".ap-rule-name, strong")?.textContent ?? row.textContent,
      );
    expect(names().filter((name) => name?.startsWith("Read-only commands"))).toHaveLength(1);
    expect(names().filter((name) => name?.startsWith("LEMON notes"))).toHaveLength(1);
    expect(container.querySelectorAll(".ap-rule-row")).toHaveLength(2);
    unmount();
    setCatalog("ko", catalogs.ko, {});
    const korean = render(<RulesList rules={defaults} host="local" onMessage={() => undefined} />);
    expect(korean.container.textContent).toContain("LEMON 메모");
    expect(korean.container.textContent).not.toContain("가정 기록");
  });
});

describe("N4-P2-17 the rule edited in the list is a box named after it", () => {
  it("draws the form boxed under `Editing: npm test`, named so for a screen reader", () => {
    setCatalog("en", catalogs.en, {});
    render(
      <RulesList
        rules={[rule("r-1", { agent: "claude-code", match: { commandPrefix: ["npm", "test"] } })]}
        host="local"
        onMessage={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Edit the rule/ }));
    const form = screen.getByRole("form", { name: "Editing: npm test" });
    expect(form.className).toContain("ap-rule-boxed");
    expect(form.firstElementChild?.textContent).toBe("Editing: npm test");
    const css = sheet("extension/webview/approval/approval.css");
    expect(winner(css, form, "border", 1600)).toMatch(/^1px solid var\(--ap-border\)/);
    expect(winner(css, form, "margin-block", 1600)).toBe("2px 8px");
  });

  it("names a default rule by its words, in Korean too (K4-6)", () => {
    setCatalog("ko", catalogs.ko, {});
    render(
      <RulesList
        rules={[rule("r-1", { agent: "claude-code", match: { commandPrefix: ["npm", "test"] } })]}
        host="local"
        onMessage={() => undefined}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: /편집/ })[0]!);
    expect(screen.getByRole("form", { name: "편집 중: npm test" })).toBeTruthy();
    expect(screen.getByText("다음으로 시작하는 명령")).toBeTruthy();
  });
});

describe("N4-P2-8 the API billing is one line", () => {
  it("writes `API key · Billed so far: $3.84 · today on this computer: $2.05` in one block", () => {
    setCatalog("en", catalogs.en, {});
    const usage = windowFixture().selected!.usage!;
    const { container } = render(
      <UsagePanel
        usage={{ ...usage, billing: "api", costUsd: 3.84 }}
        prices={{ date: "2026-12-20", source: "test", models: {} }}
        today={{ host: "this computer", costUsd: 2.05 }}
      />,
    );
    const billing = container.querySelector(".lm-usage-billing")!;
    expect(billing.getAttribute("data-billing")).toBe("api");
    // Inline parts only: no block of its own for the day's total.
    expect(billing.querySelector("div")).toBeNull();
    expect(Array.from(billing.childNodes).map((node) => node.textContent)).toEqual([
      "API key",
      "Billed so far: $3.84 · today on this computer: $2.05",
    ]);
    const css = sheet("extension/webview/usage/UsagePanel.css");
    expect(winner(css, billing, "flex-direction", 300)).toBe("row");
    expect(winner(css, billing.querySelector(".lm-usage-today")!, "white-space", 300)).toBe(
      "nowrap",
    );
  });
});

describe("K4-8 and K4-9 the Korean of the question card and the remote note", () => {
  it("ends the decision sentence with a colon before the key", () => {
    expect(catalogs.en["approval.question.key"]).toBe("Your answer is kept as the decision: {key}");
    expect(catalogs.ko["approval.question.key"]).toBe("답변은 다음 결정으로 저장됩니다: {key}");
  });

  it("says the result or its reason, not `적용됨 또는`", () => {
    for (const key of ["approve", "deny", "other"]) {
      const text = catalogs.ko[`remote.uncertain.${key}`]!;
      expect(text).toContain("적용 결과나 그 이유를 보여 줍니다");
      expect(text).not.toContain("적용됨 또는");
    }
  });
});
