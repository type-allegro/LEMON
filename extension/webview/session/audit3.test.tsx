// @vitest-environment jsdom
// The session window shell after the third B15 audit (G8-DESIGN-3, G8-UIPOL-5): each finding the
// markup, the state or the stylesheets decide, at its cause. A stylesheet's winner for an element
// is read with the cascade of ./cascadeTest.ts, since jsdom applies no media query.
import { fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { menuAlign } from "../approval/model";
import { windowFixture } from "./fixture";
import { sheet, winner } from "./cascadeTest";
import { mountSession } from "./testHarness";

const styles = sheet("extension/webview/webview.css", "extension/webview/session/session.css");

/** The live window with no approval waiting: a running session. */
function running() {
  const state = windowFixture();
  state.selected = { ...state.selected!, approvals: [] };
  state.sessions[0] = { ...state.sessions[0]!, pending: 0 };
  return state;
}

describe("N3-P1-1 a narrow window keeps a way to the list and the rail", () => {
  it("shows Sessions and Context in the header row below 760 px (session-narrow at 684 px)", () => {
    const { container } = mountSession(running());
    const row = container.querySelector(".session-mobile-header")!;
    const [sessions, context] = Array.from(row.querySelectorAll("button"));
    const headerContext = container.querySelector(
      ".session-live-controls button.session-context-toggle",
    )!;
    // 684 px, the editor of the laptop's session-narrow frames, and 470 px of the walkthrough.
    for (const width of [684, 470]) {
      expect(winner(styles, row, "display", width), `${width}`).toBe("flex");
      expect(winner(styles, sessions!, "display", width)).toBe("inline-flex");
      expect(winner(styles, context!, "display", width)).toBe("inline-flex");
      // Context is said once: the row's, not the header's as well.
      expect(winner(styles, headerContext, "display", width)).toBe("none");
    }
    // Between 760 and 1099 px the list is a column again and Context sits in the header.
    expect(winner(styles, row, "display", 900)).toBe("none");
    expect(winner(styles, headerContext, "display", 900)).toBe("inline-flex");
    // Wide, neither: the rail is a column.
    expect(winner(styles, row, "display", 1300)).toBe("none");
    expect(winner(styles, headerContext, "display", 1300)).toBe("none");
  });

  it("shows the header row on the start screen below 760 px, and the toolbar between", () => {
    const state = windowFixture("empty");
    const { container } = mountSession(state);
    const row = container.querySelector(".session-mobile-header")!;
    const toolbar = container.querySelector(".session-start-toolbar")!;
    expect(winner(styles, row, "display", 470)).toBe("flex");
    expect(winner(styles, toolbar, "display", 470)).toBe("none");
    expect(winner(styles, row, "display", 900)).toBe("none");
    expect(winner(styles, toolbar, "display", 900)).toBe("inline-flex");
  });
});

/** The failed session of the session-failed scene: Claude Code exited with code 1, 8 s ago. */
function failed() {
  const state = running();
  const at = state.now;
  const session = {
    ...state.selected!.session,
    state: "ended" as const,
    ended: at - 8_000,
    process: {
      mode: "direct" as const,
      cwd: "/expense-cli",
      state: "failed" as const,
      turn: "turn-3",
      pid: 4242,
      paused: false,
      tools: { edit: "allow" as const, bash: "ask" as const, web: "ask" as const },
      model: "claude-sonnet-5",
      started: state.selected!.session.started,
      ended: at - 8_000,
      exit: 1,
      error: {
        code: "session.error.exited",
        args: {
          tool: "Claude Code",
          code: "1",
          line: "rate limit reached, try again in 5 minutes",
        },
        text: "Claude Code exited with code 1. rate limit reached, try again in 5 minutes",
      },
    },
    now: {
      ...state.selected!.session.now!,
      activity: "ended" as const,
      since: at - 8_000,
      text: { code: "now.ended", args: {}, text: "Ended" },
      where: null,
    },
  };
  state.selected = { ...state.selected!, session };
  state.sessions[0] = { ...state.sessions[0]!, session };
  return state;
}

/** The state line of the list row titled `title`. */
function stateLine(container: HTMLElement, title: string): HTMLElement {
  const row = Array.from(container.querySelectorAll<HTMLElement>("[data-session-row]")).find(
    (item) => item.querySelector(".session-row-head strong")?.textContent === title,
  );
  expect(row, title).toBeTruthy();
  return row!.querySelector(".session-row-detail") as HTMLElement;
}

/** The words of a state line. */
const words = (line: HTMLElement) => line.querySelector(".session-ellipsis")?.textContent;

/** The count of requests of the row a state line is on: at the end of the line above, under the
 * time (N4-P2-1), not on the state line. */
const countOf = (line: HTMLElement) => {
  expect(line.querySelector(".session-count")).toBeNull();
  return line.parentElement?.querySelector(".session-row-flags > .session-count");
};

const SELECTED = "Add monthly budget limits";
const README = "Shorter README examples";
const SPEED = "Speed up report for 5 years";

/** Sets the `now` or the end of the row titled `title`. */
function change(
  state: ReturnType<typeof windowFixture>,
  title: string,
  over: Partial<NonNullable<ReturnType<typeof windowFixture>["selected"]>["session"]>,
  pending?: number,
) {
  state.sessions = state.sessions.map((row) =>
    row.session.title === title
      ? {
          ...row,
          ...(pending === undefined ? {} : { pending }),
          session: { ...row.session, ...over },
        }
      : row,
  );
}

const coded = (code: string, args: Record<string, string> = {}) => ({ code, args, text: "" });

describe("N3-P1-5 a failed session reads as failed in the list", () => {
  it("writes Failed and the reason in the error tone, not `Ended 0m ago`", () => {
    const view = mountSession(failed());
    const line = stateLine(view.container, SELECTED);
    expect(words(line)).toBe("Failed · rate limit reached, try again in 5 minutes");
    expect(line.title).toBe("Failed · rate limit reached, try again in 5 minutes");
    expect(line.className).toContain("session-tone-error");
    expect(line.querySelector(".codicon-error")).toBeTruthy();
    // The icon carries the error color even on the selected row, whose words keep the selection's.
    expect(winner(styles, line.querySelector(".codicon")!, "color", 1600)).toBe(
      "var(--session-error)",
    );
    expect(winner(styles, line, "color", 1600)).toBe("inherit");
    view.language("ko");
    expect(words(stateLine(view.container, SELECTED))).toBe(
      "실패 · rate limit reached, try again in 5 minutes",
    );
  });

  it("is in the error color on a row that is not selected", () => {
    const state = failed();
    const row = state.sessions[0]!;
    state.sessions[0] = { ...row, session: { ...row.session, id: 99, title: "Failed elsewhere" } };
    const { container } = mountSession(state);
    const line = stateLine(container, "Failed elsewhere");
    expect(winner(styles, line, "color", 1600)).toBe("var(--session-error)");
  });

  it("says `Ended just now` in its first minute, and `Ended 3m ago` after", () => {
    const state = running();
    change(state, README, { state: "ended", ended: state.now - 20_000, now: null });
    change(state, SPEED, { state: "ended", ended: state.now - 3 * 60_000, now: null });
    const view = mountSession(state);
    const readme = stateLine(view.container, README);
    expect(words(readme)).toBe("Ended just now");
    expect(words(stateLine(view.container, SPEED))).toBe("Ended 3m ago");
    // An end says nothing of success: a neutral stop, not the green check (N3-P2-4).
    expect(readme.querySelector(".codicon-stop-circle")).toBeTruthy();
    expect(readme.className).toContain("session-tone-plain");
    view.language("ko");
    expect(words(stateLine(view.container, README))).toBe("방금 종료됨");
  });
});

describe("N3-P2-1 a question is counted apart from approvals", () => {
  it("writes `Waiting for your answer` on the row of a session that asks", () => {
    const state = running();
    const question = {
      id: "q-1",
      session: state.selected!.session.id,
      episode: 14,
      question: "Should a limit reset on the 1st of the month or 30 days after it was set?",
      options: [],
      default: null,
      why: null,
      key: null,
      state: "pending" as const,
      answer: null,
      option: null,
      decision: null,
      seq: 31,
    };
    state.selected = { ...state.selected!, questions: [question] };
    state.sessions[0] = { ...state.sessions[0]!, pending: 1 };
    const view = mountSession(state);
    const line = stateLine(view.container, SELECTED);
    expect(words(line)).toBe("Waiting for your answer");
    expect(line.querySelector(".codicon-question")).toBeTruthy();
    expect(countOf(line)?.getAttribute("aria-label")).toBe("1 question");
    view.language("ko");
    const ko = stateLine(view.container, SELECTED);
    expect(words(ko)).toBe("답변 대기 중");
    expect(countOf(ko)?.getAttribute("aria-label")).toBe("질문 1건");
  });

  it("reads another row's question from its now record, and an approval stays an approval", () => {
    const state = windowFixture();
    const readme = state.sessions.find((row) => row.session.title === README)!.session;
    change(
      state,
      README,
      {
        now: {
          ...readme.now!,
          activity: "question",
          text: coded("now.question", { text: "Which?" }),
        },
      },
      1,
    );
    const { container } = mountSession(state);
    expect(words(stateLine(container, SELECTED))).toBe("Waiting for approval");
    expect(countOf(stateLine(container, SELECTED))?.getAttribute("aria-label")).toBe(
      "1 pending request",
    );
    expect(words(stateLine(container, README))).toBe("Waiting for your answer");
  });
});

describe("N3-P2-4 each outcome of a row has its own icon", () => {
  it("draws Reverted with discard, Done with a check, Checks passed with pass", () => {
    const state = running();
    const base = state.sessions.find((row) => row.session.title === README)!.session.now!;
    const idle = (text: ReturnType<typeof coded>) => ({ ...base, activity: "idle" as const, text });
    change(state, README, { state: "idle", now: idle(coded("now.reverted")) });
    change(state, SPEED, {
      state: "idle",
      now: idle(coded("now.done", { text: "Added the --json flag." })),
    });
    const { container } = mountSession(state);
    const reverted = stateLine(container, README);
    expect(words(reverted)).toBe("Reverted by you");
    expect(reverted.querySelector(".codicon-discard")).toBeTruthy();
    const done = stateLine(container, SPEED);
    expect(words(done)).toBe("Done: Added the --json flag.");
    expect(done.querySelector(".codicon-check")).toBeTruthy();
    const passed = stateLine(container, "Add --json to list");
    expect(words(passed)).toBe("Checks passed");
    expect(passed.querySelector(".codicon-pass")).toBeTruthy();
    expect(passed.className).toContain("session-tone-ok");
    expect(winner(styles, passed.querySelector(".codicon")!, "color", 1600)).toBe(
      "var(--session-ok)",
    );
    // The words of a passed check keep the row's color; only the icon is green.
    expect(winner(styles, passed, "color", 1600)).toBeNull();
  });
});

describe("P2-14 Done is said once", () => {
  it("writes `Done`, not `Done: Done.`, on the DOING line and the row", () => {
    const state = running();
    const session = {
      ...state.selected!.session,
      state: "idle" as const,
      now: {
        ...state.selected!.session.now!,
        activity: "idle" as const,
        provenance: "claim" as const,
        text: { code: "now.done", args: { text: "Done." }, text: "Done: Done." },
      },
    };
    state.selected = { ...state.selected!, session };
    state.sessions[0] = { ...state.sessions[0]!, session };
    const view = mountSession(state);
    const doingLine = () => view.container.querySelector(".session-now dd")!.textContent;
    expect(doingLine()).toBe("Done");
    expect(words(stateLine(view.container, SELECTED))).toBe("Done");
    view.language("ko");
    expect(doingLine()).toBe("완료");
  });

  it("keeps what the agent said after the word, and a word that only starts with it", () => {
    const state = running();
    const said = (text: string) => {
      const session = {
        ...state.selected!.session,
        now: {
          ...state.selected!.session.now!,
          activity: "idle" as const,
          text: { code: "now.done", args: { text }, text: "" },
        },
      };
      return { ...state, selected: { ...state.selected!, session } };
    };
    const view = mountSession(said("Done! Added the monthly limit."));
    const doingLine = () => view.container.querySelector(".session-now dd")!.textContent;
    expect(doingLine()).toBe("Done: Added the monthly limit.");
    view.update(said("Doneness is checked by the limit."));
    expect(doingLine()).toBe("Done: Doneness is checked by the limit.");
    view.language("ko");
    view.update(said("완료. 한도를 추가했습니다."));
    expect(doingLine()).toBe("완료: 한도를 추가했습니다.");
  });
});

describe("N3-P2-2 a row's second line has the row's width", () => {
  it("puts the time on the title's line, so no column is kept for it under the title", () => {
    const { container } = mountSession(running());
    const row = container.querySelector("[data-session-row]")!;
    const head = row.querySelector(".session-row-head")!;
    expect(head.querySelector("strong")?.textContent).toBe(SELECTED);
    expect(head.querySelector("time")?.textContent).toBe("6m");
    // The meta line is not beside the time but under the title's whole line, on the line that
    // ends with the risk mark and the count (N4-P2-1).
    const sub = row.querySelector(".session-row-meta")?.parentElement;
    expect(sub?.className).toBe("session-row-sub");
    expect(sub?.parentElement?.className).toBe("session-row-content");
    expect(row.querySelector(":scope > time")).toBeNull();
    expect(winner(styles, row, "grid-template-columns", 1600)).toBe("auto minmax(0px, 1fr)");
  });
});

describe("P2-7 `Show n more` starts where the rows' titles start", () => {
  it("keeps its margin against `button.link { margin: 0 }`", () => {
    const state = windowFixture();
    state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "connected" });
    const template = state.sessions[2]!;
    state.sessions = Array.from({ length: 8 }, (_, index) => ({
      ...template,
      session: { ...template.session, id: 100 + index, title: `Task ${index}` },
    }));
    const { container } = mountSession(state);
    const more = container.querySelector(".session-more")!;
    expect(more.textContent).toBe("Show 3 more");
    // jsdom writes the calc() it parsed as `calc(1.275em + 20px)`: 14px + 6px.
    expect(winner(styles, more, "margin-inline", 1600)).toBe("calc(1.275em + 20px) 12px");
  });
});

describe("N3-P2-12 one heading shape per computer", () => {
  it("writes `DESKTOP · 1 RUNNING` with the link state at its right, and no second RUNNING", () => {
    const state = windowFixture();
    state.hosts.push({
      ...state.hosts[0]!,
      id: "desktop",
      label: "desktop",
      state: "connected",
      rttMs: 23,
    });
    state.sessions[3] = { ...state.sessions[3]!, host: "desktop" };
    const view = mountSession(state);
    const headings = () => Array.from(view.container.querySelectorAll("h3.session-group"));
    expect(headings().map((heading) => heading.firstElementChild?.textContent)).toEqual([
      "THIS COMPUTER · 3 RUNNING · 1 DONE",
      "RECENT",
      "DESKTOP · 1 RUNNING",
    ]);
    const desktop = headings()[2]!;
    expect(desktop.lastElementChild?.className).toContain("session-group-link");
    expect(desktop.lastElementChild?.textContent).toBe("Connected · 23 ms");
    expect(winner(styles, desktop, "justify-content", 1600)).toBe("space-between");
    view.language("ko");
    expect(headings()[2]!.firstElementChild?.textContent).toBe("데스크톱 · 진행 중 1개");
  });
});

/** The question of the session-question scene. */
function questionOf(id: string, text: string) {
  return {
    id,
    session: 1,
    episode: 14,
    question: text,
    options: [
      { label: "On the 1st of each month", value: "calendar" },
      { label: "30 days after it was set", value: "rolling" },
    ],
    default: "calendar",
    why: "Expenses are reported per calendar month, so the 1st keeps both views equal.",
    key: "Monthly reset",
    state: "pending" as const,
    answer: null,
    option: null,
    decision: null,
    seq: 31,
  };
}

/** The running window asking `questions`, the first asked `waited` ms ago. */
function asking(waited: number, ...texts: string[]) {
  const state = running();
  const session = {
    ...state.selected!.session,
    now: {
      ...state.selected!.session.now!,
      activity: "question" as const,
      since: state.now - waited,
      text: { code: "now.question", args: { text: texts[0]! }, text: "" },
      where: null,
    },
  };
  state.selected = {
    ...state.selected!,
    session,
    questions: texts.map((text, index) => questionOf(`q-${index + 1}`, text)),
  };
  state.sessions[0] = { ...state.sessions[0]!, pending: texts.length, session };
  return state;
}

const RESET = "Should a limit reset on the 1st of the month or 30 days after it was set?";

describe("N3-P1-2 the question card has its heading on one row and no gap", () => {
  it("puts the icon, who asks, the question and the wait in the heading row", () => {
    const { container } = mountSession(asking(12_000, RESET));
    const card = container.querySelector(".ap-question")!;
    const head = card.querySelector("header.ap-head")!;
    expect(Array.from(head.children).map((child) => child.className)).toEqual([
      "codicon codicon-question ap-icon",
      "ap-who",
      "ap-asks",
      "ap-waiting",
    ]);
    expect(head.querySelector(".ap-asks")?.textContent).toBe(RESET);
    expect(head.querySelector(".ap-waiting")?.textContent).toBe("Waiting 0:12");
    // The question's 12em basis is a width in the row; in no column of the card.
    const approvalCss = sheet("extension/webview/approval/approval.css");
    expect(winner(approvalCss, head, "flex-direction", 1600)).toBeNull();
    expect(winner(approvalCss, head, "display", 1600)).toBe("flex");
    expect(winner(approvalCss, head.querySelector(".ap-asks")!, "flex", 1600)).toBe("1 1 12em");
    expect(card.querySelector(".ap-heading")).toBeNull();
  });

  it("counts a long wait in hours, as the approval card does", () => {
    const { container } = mountSession(asking(3_725_000, RESET));
    expect(container.querySelector(".ap-question .ap-waiting")?.textContent).toBe(
      "Waiting 1:02:05",
    );
  });

  it("says that a second question waits besides the first", () => {
    const view = mountSession(asking(40_000, RESET, "Should the budget command print cents?"));
    expect(view.container.querySelectorAll(".ap-question")).toHaveLength(1);
    expect(view.container.querySelector(".ap-question .ap-asks")?.textContent).toBe(RESET);
    const more = () => view.container.querySelector(".ap-question .ap-more-requests");
    expect(more()?.textContent).toBe("1 more request waits in this session.Show next");
    expect(countOf(stateLine(view.container, SELECTED))?.textContent).toBe("2");
    view.language("ko");
    expect(more()?.textContent).toBe("이 세션에서 요청 1건이 더 기다리고 있습니다.다음 요청 보기");
  });

  it("says nothing of more questions when one waits", () => {
    const { container } = mountSession(asking(12_000, RESET));
    expect(container.querySelector(".ap-more-requests")).toBeNull();
  });
});

describe("N3-P1-9 and N3-P2-21 the approval rules", () => {
  /** The defaults of section 8.4, one per agent, and one rule of the person's. */
  function rules() {
    const state = windowFixture("empty");
    const base = state.rules[0]!;
    const rule = (
      id: string,
      agent: "claude-code" | "codex" | "*",
      match: object,
      created: number,
    ) => ({
      ...base,
      id,
      agent,
      toolName: "command",
      match: match as typeof base.match,
      created,
      risk: [],
      session: null,
    });
    state.rules = [
      rule("d-1", "claude-code", { readOnly: true }, 1),
      rule("d-2", "codex", { readOnly: true }, 2),
      rule("d-3", "claude-code", { lemonNotes: true }, 3),
      rule("d-4", "codex", { lemonNotes: true }, 4),
      { ...rule("p-1", "claude-code", { commandPrefix: ["npm", "test"] }, 5), toolName: "Bash" },
    ];
    return state;
  }

  it("lists a rule kept once per agent once, with its agents", () => {
    const view = mountSession(rules());
    const rows = Array.from(view.container.querySelectorAll(".ap-rule-row")).map((row) => [
      row.querySelector(".ap-rule-match")?.textContent,
      row.querySelector(".ap-rule-scope")?.textContent,
    ]);
    expect(rows).toEqual([
      ["Read-only commands", "Claude Code, Codex · Every session"],
      ["LEMON notes", "Claude Code, Codex · Every session"],
      ["Commands starting with npm test", "Claude Code · Every session"],
    ]);
  });

  it("removes every rule of a row, and edits each with its own agent", () => {
    const view = mountSession(rules());
    view.posted.length = 0;
    const remove = view.container
      .querySelectorAll<HTMLButtonElement>(".ap-rule-row")[0]!
      .querySelectorAll("button")[1]!;
    fireEvent.click(remove);
    expect(view.posted).toEqual([
      { type: "removeRule", host: "local", rule: "d-1" },
      { type: "removeRule", host: "local", rule: "d-2" },
    ]);
    view.posted.length = 0;
    fireEvent.click(
      view.container.querySelectorAll<HTMLElement>(".ap-rule-row")[1]!.querySelector("button")!,
    );
    const form = view.container.querySelector("form.ap-rule")!;
    // Several agents are named, not offered; the save button saves.
    expect(form.querySelector("select")).toBeNull();
    expect(form.querySelector(".ap-rule-agents")?.textContent).toBe("Claude Code, Codex");
    const save = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    expect(save.textContent).toBe("Save rule");
    fireEvent.click(save);
    const saved = view.posted.flatMap((message) =>
      message.type === "saveRule" && typeof message.rule === "object" ? [message.rule] : [],
    );
    expect(saved.map((rule) => [rule.id, rule.agent])).toEqual([
      ["d-3", "claude-code"],
      ["d-4", "codex"],
    ]);
    expect(view.posted).toHaveLength(2);
  });

  it("names the save button of one rule's form `Save rule`, `규칙 저장` in Korean", () => {
    const view = mountSession(rules());
    fireEvent.click(
      view.container.querySelectorAll<HTMLElement>(".ap-rule-row")[2]!.querySelector("button")!,
    );
    const save = () =>
      view.container.querySelector<HTMLButtonElement>("form.ap-rule button[type=submit]")!;
    expect(save().textContent).toBe("Save rule");
    expect(save().className).toBe("ap-primary");
    view.language("ko");
    expect(save().textContent).toBe("규칙 저장");
  });
});

describe("N3-P2-3 the risk mark counts risks with a sign of no kind", () => {
  it("writes `2 risks` beside a neutral sign, the kinds in its tooltip", () => {
    const view = mountSession(windowFixture());
    const own = view.container.querySelector(".session-live-header .rk-mark")!;
    expect(own.textContent).toBe("3 risks");
    expect(own.getAttribute("title")).toBe(
      "3 risk signals: Warning: Network, Warning: Reads .env, Warning: Changes package.json and package-lock.json",
    );
    const sign = own.querySelector(".codicon")!;
    expect(sign.className).toBe("codicon codicon-issues");
    const riskCss = sheet("extension/webview/risk/risk.css");
    expect(winner(riskCss, sign, "color", 1600)).toBe("inherit");
    expect(winner(riskCss, own, "border", 1600)).toBe("1px solid var(--rk-warn)");
    view.language("ko");
    expect(view.container.querySelector(".session-live-header .rk-mark")!.textContent).toBe(
      "위험 3개",
    );
  });
});

describe("N3-P2-7 the Tools chip counts, and its menu lists", () => {
  it("writes `Tools: 4 · 2 ask`, the whole list in its tooltip and its menu", () => {
    const view = mountSession(windowFixture());
    view.key("newTask");
    const summary = () =>
      view.container.querySelector("details.session-tools > summary") as HTMLElement;
    expect(summary().querySelector(".session-tools-label")?.textContent).toBe("Tools: 4 · 2 ask");
    expect(summary().title).toBe("Tools: Read, Edit, Bash ask, Web ask");
    const menu = view.container.querySelector("details.session-tools .session-popup-content")!;
    expect(
      Array.from(menu.children).map((row) => [
        row.firstChild?.textContent,
        row.querySelector("select")?.value ?? row.lastElementChild?.textContent,
      ]),
    ).toEqual([
      ["Read", "Always allowed"],
      ["Edit", "allow"],
      ["Bash", "ask"],
      ["Web", "ask"],
    ]);
    fireEvent.change(menu.querySelectorAll("select")[1]!, { target: { value: "allow" } });
    fireEvent.change(menu.querySelectorAll("select")[2]!, { target: { value: "allow" } });
    expect(summary().querySelector(".session-tools-label")?.textContent).toBe("Tools: 4");
    view.language("ko");
    expect(summary().querySelector(".session-tools-label")?.textContent).toBe("도구 4");
    fireEvent.change(menu.querySelectorAll("select")[0]!, { target: { value: "ask" } });
    // Short enough for the 12em the chip keeps in a narrow window: the number that ask shows.
    expect(summary().querySelector(".session-tools-label")?.textContent).toBe("도구 4 · 승인 1");
  });
});

describe("N3-P2-8 in High Contrast the ring is the primary's alone", () => {
  it("gives the chosen segment its 1px active border and a check, and no ring", () => {
    const view = mountSession(windowFixture());
    view.key("newTask");
    const place = view.container.querySelectorAll(".session-segments")[1]!;
    const [folder, isolated] = Array.from(place.querySelectorAll("button"));
    expect(folder!.getAttribute("aria-checked")).toBe("true");
    expect(folder!.querySelector(".codicon-check")).toBeTruthy();
    expect(winner(styles, folder!, "box-shadow", 1600)).toBeNull();
    expect(winner(styles, folder!, "border-color", 1600)).toBe(
      "var(--vscode-contrastActiveBorder, var(--vscode-button-border, transparent))",
    );
    expect(winner(styles, isolated!, "box-shadow", 1600)).toBeNull();
    const approve = view.container.querySelector(".ap-card button.ap-primary")!;
    expect(winner(styles, approve, "box-shadow", 1600)).toBe(
      "0 0 0 2px var(--vscode-contrastActiveBorder, transparent)",
    );
  });
});

describe("N3-P2-9 the Always allow menu opens under its chevron", () => {
  it("is placed in the split button, its right edge under the chevron's", () => {
    // jsdom lays nothing out: the split ends 420 px from the left, the menu is 230 px wide.
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const box = (left: number, width: number) =>
        ({
          top: 100,
          bottom: 130,
          height: 30,
          left,
          right: left + width,
          width,
          x: left,
          y: 100,
        }) as DOMRect;
      if (this.classList.contains("ap-split")) return box(220, 200);
      if (this.classList.contains("ap-menu")) return box(0, 230);
      return original.call(this);
    };
    try {
      opensUnderChevron();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });

  function opensUnderChevron() {
    const view = mountSession(windowFixture());
    const more = view.container.querySelector<HTMLButtonElement>(".ap-card .ap-more")!;
    fireEvent.click(more);
    const menu = view.container.querySelector(".ap-menu")!;
    expect(menu.parentElement?.className).toBe("ap-split");
    expect(menu.getAttribute("data-align")).toBe("end");
    // A layer placed in the window, not a box of the split: 2 px under the split (130 px), its right
    // edge under the chevron's (420 − 230 px); fixed, with no edge of its own from a rule, and,
    // as jsdom shows no popover, hidden by the rule that shows it only in the top layer.
    expect(menu.getAttribute("data-side")).toBe("below");
    expect((menu as HTMLElement).style.top).toBe("132px");
    expect((menu as HTMLElement).style.left).toBe("190px");
    const approvalCss = sheet("extension/webview/approval/approval.css");
    expect(winner(approvalCss, menu, "position", 1600)).toBe("fixed");
    expect(winner(approvalCss, menu, "inset", 1600)).toBe("auto");
    expect(winner(approvalCss, menu, "display", 1600)).toBe("none");
    expect(Array.from(menu.querySelectorAll('[role="menuitem"]'))[0]?.textContent).toBe(
      "Allow for this session only",
    );
    fireEvent.keyDown(menu, { key: "Escape" });
    view.language("ko");
    fireEvent.click(view.container.querySelector<HTMLButtonElement>(".ap-card .ap-more")!);
    expect(view.container.querySelector('.ap-menu [role="menuitem"]')?.textContent).toBe(
      "이 세션에서만 허용",
    );
  }

  it("lines up its left edge with Always allow where the chevron is too near the left edge", () => {
    expect(menuAlign({ left: 220, right: 420 }, 230, { left: 0 })).toBe("end");
    expect(menuAlign({ left: 8, right: 160 }, 230, { left: 0 })).toBe("start");
    // The split 8 px from the window's left edge, the menu 230 px wide: its left edge is placed
    // under Always allow's.
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const box = (left: number, width: number) =>
        ({
          top: 100,
          bottom: 130,
          height: 30,
          left,
          right: left + width,
          width,
          x: left,
          y: 100,
        }) as DOMRect;
      if (this.classList.contains("ap-split")) return box(8, 152);
      if (this.classList.contains("ap-menu")) return box(0, 230);
      return original.call(this);
    };
    try {
      const view = mountSession(windowFixture());
      fireEvent.click(view.container.querySelector<HTMLButtonElement>(".ap-card .ap-more")!);
      const menu = view.container.querySelector<HTMLElement>(".ap-menu")!;
      expect(menu.getAttribute("data-align")).toBe("start");
      expect(menu.style.left).toBe("8px");
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });
});

describe("N3-P2-1 and N3-P2-11 the session header's state chip", () => {
  it("draws a question, not the approval's shield, when only questions wait", () => {
    const { container } = mountSession(asking(12_000, RESET));
    const chip = container.querySelector(".session-state-chip")!;
    expect(chip.textContent).toBe("Waiting for your answer");
    expect(chip.querySelector(".codicon-question")).toBeTruthy();
    expect(chip.querySelector(".codicon-shield")).toBeNull();
    // An approval waiting is still drawn with the shield.
    const approval = mountSession(windowFixture()).container;
    expect(
      approval.querySelectorAll(".session-state-chip")[0]!.querySelector(".codicon-shield"),
    ).toBeTruthy();
  });

  it("writes `Last known: waiting for approval` while desktop does not answer", () => {
    const state = windowFixture();
    state.hosts.push({
      ...state.hosts[0]!,
      id: "desktop",
      label: "desktop",
      state: "lost",
      rttMs: null,
      lostAt: state.now - 14_000,
    });
    state.selected = { ...state.selected!, host: "desktop" };
    state.sessions[0] = { ...state.sessions[0]!, host: "desktop" };
    const view = mountSession(state);
    const chip = () => view.container.querySelector(".session-state-chip")!.textContent;
    expect(chip()).toBe("Last known: waiting for approval");
    view.language("ko");
    expect(chip()).toBe("마지막 상태: 승인 대기 중");
  });
});

describe("G8-REQFIX-1 the header in the narrowest editor", () => {
  it("gives the title a row of its own, with the state and the risk mark under it", () => {
    const view = mountSession(windowFixture());
    const css = sheet("extension/webview/webview.css");
    const row = view.container.querySelector<HTMLElement>(".session-live-title")!;
    const title = row.querySelector("h1")!;
    const at = (width: number) => [
      winner(css, row, "flex-wrap", width),
      winner(css, title, "flex-basis", width),
    ];
    // 220 px is the narrowest editor VS Code gives; the state and the risk mark alone take 200, and
    // 260 with the last known state of a desktop that is away.
    expect(at(220)).toEqual(["wrap", "100%"]);
    expect(at(420)).toEqual(["wrap", "100%"]);
    // Wider, they stand on the title's row.
    expect(at(421)).toEqual([null, "auto"]);
    // `Last known: waiting for approval` is wider than the row of 220 px: it breaks, never cut.
    const state = row.querySelector(".session-state-chip")!;
    expect(winner(css, state, "white-space", 220)).toBe("normal");
    expect(winner(css, state, "white-space", 421)).toBe("nowrap");
  });
});

describe("G8-REQFIX-1 the timeline in the narrowest editor", () => {
  const css = sheet(
    "extension/webview/webview.css",
    "extension/webview/steps/steps.css",
    "extension/webview/session/session.css",
  );

  it("gives a step's words a row of their own, under its time, icon and badge", () => {
    const view = mountSession(windowFixture());
    const step = view.container.querySelector(".session-step-editing")!;
    const place = (part: string, width: number) => [
      winner(css, step.querySelector(part)!, "grid-row", width),
      winner(css, step.querySelector(part)!, "grid-column", width),
    ];
    // Beside the time and the badge the edit card had 40 px of 220, and `Revert this edit` takes 95.
    for (const width of [220, 420]) {
      expect(place(":scope > .lm-step-main", width)).toEqual(["2", "1 / -1"]);
      expect(place(":scope > .lm-prov", width)).toEqual(["1", "3 / -1"]);
    }
    expect(place(":scope > .lm-step-main", 421)).toEqual([null, null]);
    // The code lines scroll in a box of their own, which says so.
    expect(step.querySelector(".session-diff pre")!.getAttribute("data-scroll")).toBe("both");
  });
});

describe("G8-REQFIX-1 a long unbroken command name in a step", () => {
  it("ends in an ellipsis, and does not make the timeline as wide as itself", () => {
    const css = sheet("extension/webview/webview.css", "extension/webview/session/session.css");
    const view = mountSession(windowFixture());
    const facts = view.container.querySelector(".session-step-facts > .session-command-detail")!;
    const details = facts.closest(".session-step-details")!;
    for (const width of [220, 760, 1600]) {
      expect(winner(css, details, "grid-template-columns", width)).toBe("minmax(0px, 1fr)");
      expect(winner(css, facts, "min-width", width)).toMatch(/^0(px)?$/);
    }
  });
});

describe("G8-REQFIX-1 the New Run form and the choices of a task in the narrowest editor", () => {
  const css = sheet(
    "extension/webview/webview.css",
    "extension/webview/runs/runs.css",
    "extension/webview/session/session.css",
    "extension/webview/session/runForm.css",
  );

  it("gives each field of an agent a row, with Remove at the end of the agent's label", () => {
    const view = mountSession(windowFixture());
    view.signal({ type: "focus", target: "newRun" });
    const agent = view.container.querySelector(".rn-form-agent")!;
    const columns = (width: number) => winner(css, agent, "grid-template-columns", width);
    expect(columns(520)).toBe("minmax(0px, 1fr)");
    expect(columns(521)).toContain("140px");
    expect(winner(css, agent.querySelector(":scope > button")!, "grid-area", 520)).toBe("1 / 1");
    // A fieldset and a label ask for the width of their longest content unless told otherwise.
    for (const part of [view.container.querySelector(".rn-form-agents")!, agent.children[0]!])
      expect(winner(css, part, "min-width", 220)).toMatch(/^0(px)?$/);
  });

  it("keeps a select in its box, and ends a choice too long for it in an ellipsis", () => {
    const state = windowFixture();
    state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop" });
    const view = mountSession(state);
    view.key("newTask");
    const host = view.container.querySelector('.session-composer select[aria-label="Host"]')!;
    expect(winner(css, host, "max-width", 220)).toBe("100%");
    expect(winner(css, host, "text-overflow", 220)).toBe("ellipsis");
  });
});

describe("P2-6 no short last line under the New task help", () => {
  it("balances the help's lines, as `pretty` keeps only one word off the last", () => {
    const view = mountSession(windowFixture());
    view.key("newTask");
    const help = view.container.querySelector(".session-composer-end > p")!;
    expect(help.textContent).toMatch(/until you approve\.$/);
    for (const width of [1600, 900, 470])
      expect(winner(styles, help, "text-wrap", width)).toBe("balance");
  });
});

describe("K3-3 the Korean WHERE line keeps the whole paths", () => {
  it("writes the folders of both files, as the English line does", () => {
    const view = mountSession(windowFixture());
    const where = () =>
      Array.from(view.container.querySelectorAll(".session-now > div"))[2]!.querySelector(
        ".session-where",
      )!;
    expect(where().textContent).toBe("src/commands/add.ts now imports src/budget/limits.ts");
    view.language("ko");
    expect(where().textContent).toBe(
      "src/commands/add.ts가 이제 src/budget/limits.ts를 가져옵니다",
    );
    expect(where().hasAttribute("title")).toBe(false);
  });
});

describe("P2-14 the timeline's DONE row says done once", () => {
  it("writes what the agent said after the word, and nothing after DONE for `Done.`", () => {
    const state = windowFixture();
    const last = state.selected!.steps[state.selected!.steps.length - 1]!;
    const done = (id: number, text: string) => ({
      ...last,
      id,
      kind: "done" as const,
      text,
      textCode: null,
      provenance: "claim" as const,
      supersedes: null,
      at: last.at + id,
    });
    state.selected = {
      ...state.selected!,
      steps: [
        ...state.selected!.steps,
        done(901, "Done."),
        done(902, "Done! Added the monthly limit."),
        done(903, "All done"),
      ],
    };
    const view = mountSession(state);
    const row = (id: number) => view.container.querySelector(`[data-step="${id}"]`)!;
    // `Done.` says nothing after the word: it is no row at all, not `DONE` alone (N4-P2-32).
    expect(view.container.querySelector('[data-step="901"]')).toBeNull();
    expect(row(902).querySelector(".lm-step-kind")?.textContent).toBe("DONE");
    expect(row(902).querySelector(".lm-step-text")?.textContent).toBe("Added the monthly limit.");
    expect(row(903).querySelector(".lm-step-text")?.textContent).toBe("All done");
    view.language("ko");
    expect(row(902).querySelector(".lm-step-kind")?.textContent).toBe("완료");
    expect(view.container.querySelector('[data-step="901"]')).toBeNull();
  });
});

describe("P2-4 the rail's last CHANGES row is whole in session-live", () => {
  /** The rail of the live window; jsdom lays nothing out, so the cascade gives each value. */
  function rail() {
    const { container } = mountSession(windowFixture());
    return container.querySelector(".session-context")!;
  }
  const all = sheet(
    "extension/webview/webview.css",
    "extension/webview/session/session.css",
    "extension/webview/steps/steps.css",
    "extension/webview/risk/risk.css",
    "extension/webview/usage/usage.css",
    "extension/webview/usage/UsagePanel.css",
  );

  it("holds the spacing that gains the 40 px the third row lacked at 1600 × 1000", () => {
    const aside = rail();
    // 18 px at the end before, 12 px now.
    expect(winner(all, aside, "padding", 1600)).toBe("0px 14px 12px");
    const regions = Array.from(aside.querySelectorAll(":scope > .session-region"));
    expect(regions.map((region) => region.querySelector("h2, h3")?.textContent)).toEqual([
      "WHERE IN THE CODE",
      "PLAN",
      "RISK",
      "TOKENS AND COST · this session",
      "CHANGES",
    ]);
    // Regions of 6 px over and 8 px under (8 and 10 before); only the first has 10 px over, where
    // `:first-of-type` gave 12 px to the first section and the first <div>, PLAN, both.
    for (const region of regions)
      expect(winner(all, region, "padding-block", 1600)).toBe("6px 8px");
    expect(regions.map((region) => winner(all, region, "padding-top", 1600))).toEqual([
      "10px",
      null,
      null,
      null,
      null,
    ]);
    expect(
      winner(all, regions[4]!.querySelector(".session-region-heading")!, "margin-bottom", 1600),
    ).toBe("4px");
    // The panels' parts 4 px apart in the rail (6 px before).
    for (const panel of [".lm-plan", ".rk-region", ".lm-usage"])
      expect(winner(all, aside.querySelector(panel)!, "gap", 1600)).toBe("4px");
    // CHANGES keeps its three rows.
    expect(regions[4]!.querySelectorAll(".session-changes li")).toHaveLength(3);
  });

  it("leaves the panels' own spacing elsewhere as it was", () => {
    const usage = document.createElement("section");
    usage.className = "lm-usage";
    document.body.append(usage);
    expect(winner(all, usage, "gap", 1600)).toBe("6px");
    usage.remove();
  });
});
