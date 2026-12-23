// @vitest-environment jsdom
// The timeline after the fourth B15 audit (G8-STEPPOL-2): ended and paused sessions stop reading
// as running, a person's refusal reads as a refusal, the RISK region says a request once and that
// it was declined, and empty rows and repeated sentences are gone.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Coded, JournalEvent } from "../../src/shared/journal";
import type { SessionWindowState } from "../../src/shared/messages";
import type { Approval, Process, RiskSignal, Step } from "../../src/shared/session";
import { timeOfDay } from "../../src/shared/time";
import { sessionFixture, windowFixture } from "./fixture";
import { eventIcon } from "./presentation";
import { mountSession } from "./testHarness";

const webview = readFileSync(join(process.cwd(), "extension/webview/webview.css"), "utf8");

const coded = (code: string, args: Coded["args"], text: string): Coded => ({ code, args, text });

/** An event of the fixture's episode, after its events. */
function add(state: SessionWindowState, extra: Partial<JournalEvent>): JournalEvent {
  const base = state.selected!.events[0]!;
  const event = {
    ...base,
    summaryCode: null,
    files: [],
    call: null,
    step: null,
    ...extra,
  } as JournalEvent;
  state.selected!.events = [...state.selected!.events, event];
  return event;
}

/** A step of the fixture's episode. */
function addStep(state: SessionWindowState, extra: Partial<Step> & Pick<Step, "id">): Step {
  const base = state.selected!.steps[0]!;
  const step: Step = { ...base, events: [], items: [], supersedes: null, seq: extra.id, ...extra };
  state.selected!.steps = [...state.selected!.steps, step];
  return step;
}

const row = (container: HTMLElement, step: number) =>
  container.querySelector(`[data-step="${step}"]`) as HTMLElement;

function processOf(over: Partial<Process>): Process {
  return {
    mode: "direct",
    cwd: "/expense-cli",
    state: "running",
    turn: "turn-3",
    pid: 4242,
    paused: false,
    tools: { edit: "allow", bash: "ask", web: "ask" },
    model: "claude-sonnet-5",
    started: sessionFixture.started,
    ended: null,
    exit: null,
    error: null,
    ...over,
  };
}

const ERROR = coded(
  "session.error.exited",
  { tool: "Claude Code", code: "1", line: "rate limit reached, try again in 5 minutes" },
  "Claude Code exited with code 1. rate limit reached, try again in 5 minutes",
);

/** The session-failed scene: Claude Code exited with code 1, 8 s ago. */
function failed(): SessionWindowState {
  const state = windowFixture();
  const at = state.now;
  state.selected = {
    ...state.selected!,
    approvals: [],
    session: {
      ...state.selected!.session,
      state: "ended",
      ended: at - 8_000,
      process: processOf({ state: "failed", exit: 1, ended: at - 8_000, error: ERROR }),
      now: {
        ...state.selected!.session.now!,
        activity: "ended",
        since: at - 8_000,
        text: coded("now.ended", {}, "Ended"),
        where: null,
      },
    },
  };
  return state;
}

/** The session-paused scene. */
function paused(): SessionWindowState {
  const state = windowFixture();
  state.selected = {
    ...state.selected!,
    approvals: [],
    session: {
      ...state.selected!.session,
      state: "paused",
      process: processOf({ state: "paused", paused: true }),
      now: {
        ...state.selected!.session.now!,
        activity: "paused",
        text: coded("now.paused", {}, "Paused by you"),
        where: null,
      },
    },
  };
  return state;
}

const plan = (container: HTMLElement) =>
  container.querySelector('.lm-plan-item[data-status="in_progress"] .codicon') as HTMLElement;

describe("N4-P2-4: an ended or paused session stops reading as running", () => {
  it("runs: EDITING NOW with its live diff, and the plan's item in progress spins", () => {
    const { container } = mountSession(windowFixture());
    const editing = container.querySelector("[data-editing]") as HTMLElement;
    expect(editing.getAttribute("data-editing")).toBe("now");
    expect(editing.querySelector(".lm-step-kind")?.textContent).toBe("EDITING NOW");
    expect(editing.querySelector(".session-diff pre")).toBeTruthy();
    expect(plan(container).className).toContain("codicon-modifier-spin");
    expect(container.querySelector("[data-failed]")).toBeNull();
  });

  it("failed: EDITED without the live diff, no spinner, and a FAILED row at the end", () => {
    const view = mountSession(failed());
    const editing = view.container.querySelector("[data-editing]") as HTMLElement;
    expect(editing.getAttribute("data-editing")).toBe("done");
    expect(editing.querySelector(".lm-step-kind")?.textContent).toBe("EDITED");
    // Open, Diff and Revert this edit stay; the diff of an edit under way does not.
    expect(within(editing).getByRole("button", { name: "Diff" })).toBeTruthy();
    expect(editing.querySelector(".session-diff pre")).toBeNull();
    expect(plan(view.container).className).toContain("codicon-debug-stop");
    expect(plan(view.container).className).not.toContain("codicon-modifier-spin");
    expect(
      view.container.querySelector('.lm-plan-item[data-status="in_progress"] .lm-sr')?.textContent,
    ).toBe("stopped: ");
    // The FAILED row is the timeline's last row, in LEMON's words with the agent's quoted under.
    const rows = view.container.querySelectorAll(".session-timeline li.lm-step");
    const last = rows[rows.length - 1] as HTMLElement;
    expect(last.hasAttribute("data-failed")).toBe(true);
    expect(last.querySelector(".lm-step-kind")?.textContent).toBe("FAILED");
    expect(last.querySelector(".lm-step-icon")?.className).toContain("codicon-error");
    expect(last.querySelector(".session-error-text")?.textContent).toBe(
      "Claude Code exited with code 1.",
    );
    expect(last.querySelector("q.session-error-said")?.textContent).toBe(
      "rate limit reached, try again in 5 minutes",
    );
    expect(last.querySelector(".lm-prov")?.textContent).toBe("Fact");
    expect(last.hasAttribute("role")).toBe(false);
    view.language("ko");
    expect(editing.querySelector(".lm-step-kind")?.textContent).toBe("수정함");
    const failedRow = view.container.querySelector("[data-failed]") as HTMLElement;
    expect(failedRow.querySelector(".lm-step-kind")?.textContent).toBe("실패");
    expect(failedRow.querySelector(".session-error-text")?.textContent).toBe(
      "Claude Code가 코드 1로 종료되었습니다.",
    );
  });

  it("paused: EDITED and the plan's item shows the pause, not a spinner", () => {
    const { container } = mountSession(paused());
    const editing = container.querySelector("[data-editing]") as HTMLElement;
    expect(editing.querySelector(".lm-step-kind")?.textContent).toBe("EDITED");
    expect(plan(container).className).toContain("codicon-debug-pause");
    expect(plan(container).className).not.toContain("codicon-modifier-spin");
    expect(container.querySelector("[data-failed]")).toBeNull();
  });

  it("done or idle: EDITED without the live diff, and no spinner, once the turn is over", () => {
    for (const code of ["now.done", "now.idle"]) {
      const state = windowFixture();
      const selected = state.selected!;
      state.selected = {
        ...selected,
        approvals: [],
        questions: [],
        session: {
          ...selected.session,
          state: "idle",
          process: processOf({ state: "idle" }),
          now: {
            ...selected.session.now!,
            activity: "idle",
            text: coded(code, {}, "Done"),
            where: null,
          },
        },
      };
      const { container, unmount } = mountSession(state);
      const editing = container.querySelector("[data-editing]") as HTMLElement;
      expect(editing.getAttribute("data-editing"), code).toBe("done");
      expect(editing.querySelector(".lm-step-kind")?.textContent, code).toBe("EDITED");
      expect(within(editing).getByRole("button", { name: "Diff" })).toBeTruthy();
      expect(editing.querySelector(".session-diff pre"), code).toBeNull();
      expect(plan(container).className, code).toContain("codicon-debug-stop");
      expect(plan(container).className, code).not.toContain("codicon-modifier-spin");
      unmount();
    }
  });

  it("keeps EDITING NOW while a request of the turn waits for the person", () => {
    const { container } = mountSession(windowFixture());
    expect(container.querySelector("[data-editing]")?.getAttribute("data-editing")).toBe("now");
    // The request makes the turn go on, whatever else the session's record says.
    const idle = windowFixture();
    idle.selected = {
      ...idle.selected!,
      session: { ...idle.selected!.session, state: "idle", process: null, now: null },
    };
    expect(idle.selected.approvals.some((item) => item.state === "pending")).toBe(true);
    const held = mountSession(idle);
    expect(held.container.querySelector("[data-editing]")?.getAttribute("data-editing")).toBe(
      "now",
    );
  });

  it("stops the spinner of a PLAN row's item in the timeline too", () => {
    const state = paused();
    state.selected!.steps = state.selected!.steps.map((step) =>
      step.id === 1
        ? { ...step, items: [{ text: "Check the limit", status: "in_progress", source: "todo" }] }
        : step,
    );
    const { container } = mountSession(state);
    const item = row(container, 1).querySelector('.lm-step-items [data-status="in_progress"]');
    expect(item?.querySelector(".codicon")?.className).toContain("codicon-debug-pause");
  });

  it("colors the FAILED row and writes the agent's words on a line of their own", () => {
    expect(webview).toMatch(
      /\.session-step-failed > \.lm-step-icon,\s*\.session-step-failed > \.lm-step-main \.lm-step-kind \{\s*color: var\(--vscode-errorForeground/,
    );
    expect(webview).toMatch(/\.session-error-said \{\s*display: block;/);
  });
});

describe("N4-P2-3: the header writes the agent's words apart from LEMON's sentence", () => {
  it("ends the sentence with its period and quotes the agent's line under it", () => {
    const view = mountSession(failed());
    const alert = view.container.querySelector(".session-live-header [role='alert']")!;
    expect(alert.querySelector(".session-error-text")?.textContent).toBe(
      "Claude Code exited with code 1.",
    );
    expect(alert.querySelector("q.session-error-said")?.textContent).toBe(
      "rate limit reached, try again in 5 minutes",
    );
    view.language("ko");
    expect(alert.querySelector(".session-error-text")?.textContent).toBe(
      "Claude Code가 코드 1로 종료되었습니다.",
    );
  });
});

/** A declined `npm install date-fns@4` request of the hook stand-in, with its decision event. */
function declined(state: SessionWindowState, id: string, at: number, event: number): Approval {
  const base = state.selected!.approvals[0]!;
  const signal: RiskSignal = { ...base.risk[0]!, id: `network-${id}`, approval: id, at };
  const approval: Approval = {
    ...base,
    id,
    title: coded(
      "approval.title.run",
      { command: "npm install date-fns@4" },
      "Run npm install date-fns@4",
    ),
    risk: [signal],
    state: "denied",
    decision: "deny",
    requested: at,
    decided: at + 3_000,
    seq: event,
  };
  add(state, {
    id: event,
    seq: event,
    at: at + 3_000,
    kind: "approval",
    summary: "Approval denied",
    detail: { kind: "approval", approval: id, phase: "decided", decision: "deny" },
  });
  state.selected!.risk = [...state.selected!.risk, signal];
  return approval;
}

describe("N4-P2-5: a person's refusal reads as a refusal", () => {
  it("writes DECLINED with a neutral icon and `declined to run …`, in English and Korean", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    const approval = declined(state, "deny-1", started + 300_000, 70);
    state.selected!.approvals = [approval];
    addStep(state, {
      id: 8,
      at: started + 303_500,
      kind: "blocked",
      provenance: "fact",
      source: "event",
      text: "You declined Run npm install date-fns@4",
      textCode: coded(
        "steps.fact.declined",
        { title: "Run npm install date-fns@4" },
        "You declined Run npm install date-fns@4",
      ),
      events: [70],
    });
    const view = mountSession(state);
    const declinedRow = row(view.container, 8);
    expect(declinedRow.getAttribute("data-choice")).toBe("declined");
    expect(declinedRow.querySelector(".lm-step-kind")?.textContent).toBe("DECLINED");
    const icon = declinedRow.querySelector(".lm-step-icon")!.className;
    expect(icon).toContain("codicon-circle-slash");
    expect(icon).not.toContain("codicon-error");
    expect(declinedRow.querySelector(".lm-step-text")?.textContent).toBe(
      "You declined to run npm install date-fns@4",
    );
    view.language("ko");
    expect(row(view.container, 8).querySelector(".lm-step-kind")?.textContent).toBe("거부함");
    expect(row(view.container, 8).querySelector(".lm-step-text")?.textContent).toBe(
      "npm install date-fns@4 실행 요청을 거부했습니다",
    );
  });

  it("writes STOPPED for a stop the person asked for, and LEMON's retry after a refusal", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    const approval = declined(state, "deny-2", started + 300_000, 71);
    state.selected!.approvals = [approval];
    addStep(state, {
      id: 8,
      at: started + 304_000,
      kind: "decision",
      provenance: "inference",
      source: "rule:retry-after-deny",
      text: "Tried another way after you declined Run npm install date-fns@4",
      textCode: coded(
        "steps.retry",
        { title: "Run npm install date-fns@4" },
        "Tried another way after you declined Run npm install date-fns@4",
      ),
      events: [71],
    });
    addStep(state, {
      id: 9,
      at: started + 305_000,
      kind: "blocked",
      provenance: "fact",
      source: "event",
      text: "Stopped by you",
      textCode: coded("steps.fact.stopped", {}, "Stopped by you"),
    });
    const { container } = mountSession(state);
    expect(row(container, 8).querySelector(".lm-step-text")?.textContent).toBe(
      "Tried another way after you declined to run npm install date-fns@4",
    );
    expect(row(container, 9).querySelector(".lm-step-kind")?.textContent).toBe("STOPPED");
    expect(row(container, 9).getAttribute("data-choice")).toBe("stopped");
  });
});

describe("N4-P2-6: the RISK region says a request once, and that it was declined", () => {
  const rows = (container: HTMLElement) =>
    Array.from(container.querySelectorAll(".rk-region .rk-row .rk-text")).map(
      (item) => item.textContent,
    );

  it("groups the requests for one command and says when the person declined them", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    // The fixture's pending request is answered; the agent asked twice more, declined each time.
    state.selected!.approvals = [
      declined(state, "deny-1", started + 100_000, 70),
      declined(state, "deny-2", started + 200_000, 71),
    ];
    state.selected!.risk = state.selected!.risk.filter((signal) => signal.approval !== "fixture");
    const view = mountSession(state);
    // The second refusal at started + 203 s, as a time of day (N5-P2-24).
    const read = state.selected!.risk.find((signal) => signal.kind === "secret")!;
    expect(rows(view.container)).toEqual([
      `Network command: npm install date-fns@4, declined 2 times, last at ${timeOfDay(started + 203_000, "en")}`,
      `Read .env at ${timeOfDay(read.at, "en")}`,
    ]);
    expect(view.container.textContent).not.toContain("waits for you");
    expect(view.container.querySelector(".rk-count")?.textContent).toBe("2 signals");
    view.language("ko");
    expect(rows(view.container)[0]).toBe(
      `네트워크 명령: npm install date-fns@4 · 2번 거부함(마지막 ${timeOfDay(started + 203_000, "ko")})`,
    );
  });

  it("says `waits for you` only while a request waits, and a single refusal without a count", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    const answered = declined(state, "deny-1", started + 100_000, 70);
    state.selected!.approvals = [state.selected!.approvals[0]!, answered];
    const view = mountSession(state);
    // The fixture's request still waits: its signal and the declined one are one row that waits.
    // The rows go in the kind order of section 16.1 (N5-P2-31).
    const read = state.selected!.risk.find((signal) => signal.kind === "secret")!;
    expect(rows(view.container)[0]).toBe("Network command waits for you");
    expect(rows(view.container)).toEqual([
      "Network command waits for you",
      `Read .env at ${timeOfDay(read.at, "en")}`,
      "Dependency change waits for you",
    ]);
    state.selected!.approvals = [answered];
    state.selected!.risk = state.selected!.risk.filter((signal) => signal.approval !== "fixture");
    view.update({ ...state });
    expect(rows(view.container)[0]).toBe(
      `Network command: npm install date-fns@4, declined at ${timeOfDay(started + 103_000, "en")}`,
    );
  });
});

describe("N4-P2-9: a failed check does not say its exit code twice", () => {
  it("leaves `(exit 1)` out of the VERIFY sentence when the command under it says `Exit 1`", () => {
    const state = windowFixture();
    state.selected!.steps = state.selected!.steps.map((step) =>
      step.id === 4
        ? {
            ...step,
            text: "npm test -- checkout failed (exit 1)",
            textCode: coded(
              "steps.fact.failed",
              { check: "npm test -- checkout", exit: 1 },
              "npm test -- checkout failed (exit 1)",
            ),
          }
        : step,
    );
    const view = mountSession(state);
    const verify = row(view.container, 4);
    expect(verify.querySelector(".lm-step-text")?.textContent).toBe("npm test -- checkout failed");
    expect(verify.getAttribute("data-outcome")).toBe("failed");
    expect(verify.querySelector(".session-step-facts")?.textContent).toContain("Exit 1");
    view.language("ko");
    expect(row(view.container, 4).querySelector(".lm-step-text")?.textContent).toBe(
      "npm test -- checkout 실패",
    );
  });

  it("keeps the exit code when no command under the step says it", () => {
    const state = windowFixture();
    state.selected!.events = state.selected!.events.filter((event) => event.id !== 4);
    state.selected!.steps = state.selected!.steps.map((step) =>
      step.id === 4
        ? {
            ...step,
            events: [],
            textCode: coded(
              "steps.fact.failed",
              { check: "npm test", exit: 1 },
              "npm test failed (exit 1)",
            ),
          }
        : step,
    );
    const { container } = mountSession(state);
    expect(row(container, 4).querySelector(".lm-step-text")?.textContent).toBe(
      "npm test failed (exit 1)",
    );
  });
});

describe("N4-P2-10: a raw event's icon says what it records", () => {
  it("gives a revert `discard`, a retired decision `history`, and no kind the empty dot", () => {
    const event = (detail: JournalEvent["detail"]) => ({ detail }) as JournalEvent;
    expect(
      eventIcon(
        event({
          kind: "revert",
          revert: "r1",
          target: { kind: "edit", event: 27 },
          files: ["src/rv15.ts"],
        }),
      ),
    ).toBe("discard");
    expect(eventIcon(event({ kind: "decision", decision: 2, action: "retired" }))).toBe("history");
    expect(eventIcon(event({ kind: "decision", decision: 2, action: "created" }))).toBe(
      "milestone",
    );
    expect(eventIcon(event({ kind: "session", phase: "start", reason: null }))).toBe("debug-start");
  });

  it("draws the row of a revert in `Show all events` with that icon", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    add(state, {
      id: 80,
      seq: 80,
      at: started + 365_000,
      kind: "revert",
      actor: "person",
      summary: "Reverted edit in src/rv15.ts (#27)",
      detail: {
        kind: "revert",
        revert: "r1",
        target: { kind: "edit", event: 27 },
        files: ["src/rv15.ts"],
      },
    });
    const view = mountSession(state);
    fireEvent.click(within(view.container).getByRole("button", { name: "Show all events" }));
    const revert = view.container.querySelector('[data-event-id="80"]')!;
    expect(revert.querySelector(":scope > .codicon")?.className).toContain("codicon-discard");
  });
});

describe("N4-P2-32: a DONE that says only that it is done is no row", () => {
  it("leaves out `DONE` with no words and its fold, and `Show all events` still lists them", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    add(state, {
      id: 90,
      seq: 90,
      at: started + 370_000,
      kind: "message",
      step: 7,
      summary: "Done.",
      detail: { kind: "message", text: "Done.", phase: "final" },
    });
    addStep(state, {
      id: 8,
      at: started + 370_500,
      kind: "done",
      provenance: "claim",
      source: "final",
      text: "Done.",
      textCode: null,
      events: [90],
    });
    const view = mountSession(state);
    expect(view.container.querySelector('[data-kind="done"]')).toBeNull();
    expect(view.container.querySelector('[data-step="7"] .lm-step-events')).toBeNull();
    expect(view.container.querySelector(".session-events")).toBeNull();
    fireEvent.click(within(view.container).getByRole("button", { name: "Show all events" }));
    expect(view.container.querySelector('[data-event-id="90"]')?.textContent).toContain("Done.");
  });

  it("keeps a DONE that says what was done", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    addStep(state, {
      id: 8,
      at: started + 370_500,
      kind: "done",
      provenance: "claim",
      source: "final",
      text: "Done! Added the limit.",
      textCode: null,
    });
    const { container } = mountSession(state);
    expect(row(container, 8).querySelector(".lm-step-text")?.textContent).toBe("Added the limit.");
  });
});

describe("N4-P2-33: WHY does not repeat the NEXT row", () => {
  const unverified = coded(
    "steps.unverified",
    {},
    "Not verified: no check ran after the last edit",
  );

  /** The fixture after a turn that ended with no check after its edit. */
  function notVerified(reasons: boolean): SessionWindowState {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    if (!reasons)
      state.selected!.steps = state.selected!.steps.filter(
        (step) => !["plan", "next", "decision", "hypothesis", "cause"].includes(step.kind),
      );
    addStep(state, {
      id: 20,
      at: started + 371_000,
      kind: "next",
      provenance: "inference",
      source: "rule:unverified",
      text: unverified.text,
      textCode: unverified,
    });
    state.selected!.session = {
      ...state.selected!.session,
      now: {
        ...state.selected!.session.now!,
        why: { text: unverified, provenance: "inference", step: 20 },
      },
    };
    return state;
  }

  const why = (container: HTMLElement) =>
    within(container.querySelector<HTMLElement>(".session-now")!).getByText("WHY").closest("div")!;

  it("quotes the prompt in its place, which the timeline then does not write again", () => {
    const view = mountSession(notVerified(false));
    const line = why(view.container);
    expect(line.querySelector("dd")?.textContent).toBe(
      "Your prompt: “Warn me when a category goes over its monthly limit”",
    );
    expect(line.querySelector(".session-provenance")?.textContent).toBe("Fact");
    expect(row(view.container, 20).querySelector(".lm-step-text")?.textContent).toBe(
      "Not verified: no check ran after the last edit",
    );
    expect(view.container.querySelector(".session-instruction")).toBeNull();
  });

  it("says the newest other reason of the episode when there is one", () => {
    const { container } = mountSession(notVerified(true));
    const line = why(container);
    expect(line.querySelector("dd")?.textContent).toBe(
      "Install date-fns, add the expense budget command, run all tests.",
    );
    expect(line.querySelector(".session-provenance")?.textContent).toBe("Agent claim");
    // The prompt is not quoted now: it is written under its heading.
    expect(container.querySelector(".session-instruction")?.textContent).toBe(
      "Warn me when a category goes over its monthly limit",
    );
  });
});

describe("N4-P2-34: WHERE offers `Show on map` only where there is a map", () => {
  it("leaves the link out when the folder has no source file the map draws", () => {
    const state = windowFixture();
    state.miniMap = { ...state.miniMap!, graph: { ...state.miniMap!.graph, nodes: [], edges: [] } };
    const { container } = mountSession(state);
    const strip = within(container.querySelector<HTMLElement>(".session-now")!);
    expect(container.querySelector(".session-now .session-where")!.textContent).toBe(
      "src/commands/add.ts now imports src/budget/limits.ts",
    );
    expect(strip.queryByRole("button", { name: "Show on map" })).toBeNull();
  });

  it("leaves it out while the map has not come, and offers it with a map", () => {
    const state = windowFixture();
    const view = mountSession({ ...state, miniMap: null });
    const strip = () => within(view.container.querySelector<HTMLElement>(".session-now")!);
    expect(strip().queryByRole("button", { name: "Show on map" })).toBeNull();
    view.update(state);
    expect(strip().getByRole("button", { name: "Show on map" })).toBeTruthy();
  });
});

describe("N4-P2-35: a prompt group with nothing else under it shows its prompt", () => {
  it("writes the prompt the WHY line quotes when the episode has no row yet", () => {
    const state = windowFixture();
    state.selected!.events = state.selected!.events.filter((event) => event.id === 1);
    state.selected!.steps = [];
    state.selected!.editingNow = null;
    const { container } = mountSession(state);
    const episode = container.querySelector(".session-episode[open]") as HTMLElement;
    expect(episode.querySelector(".session-instruction")?.textContent).toBe(
      "Warn me when a category goes over its monthly limit",
    );
  });
});

describe("N-P2-3: a fold that only repeats another part of the window stays out of sight", () => {
  it("keeps `Session events` of the session's start and model out of sight", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    add(state, {
      id: 0,
      seq: 0,
      at: started - 1_000,
      episode: null,
      kind: "session",
      summary: "Session started",
      detail: { kind: "session", phase: "start", reason: "startup" },
    });
    const view = mountSession(state);
    const fold = view.container.querySelector(".session-unassigned") as HTMLElement;
    expect(fold.hasAttribute("data-said")).toBe(true);
    expect(fold.querySelector("summary")?.textContent).toBe("Session events");
    // An event of no episode that says something of its own keeps the fold in sight.
    add(state, {
      id: -1,
      seq: -1,
      at: started - 500,
      episode: null,
      kind: "command",
      summary: "Ran ls",
      detail: {
        kind: "command",
        command: "ls",
        exitCode: 0,
        failed: false,
        check: false,
        output: "",
        durationMs: 10,
        declined: false,
      },
    });
    view.update({ ...state });
    expect(view.container.querySelector(".session-unassigned")?.hasAttribute("data-said")).toBe(
      false,
    );
    // Out of sight, not out of reach.
    const hidden = webview.match(
      /\.session-unassigned\[data-said\]:not\(\[open\]\):not\(:focus-within\) \{[^}]*\}/,
    )?.[0];
    expect(hidden).toMatch(/clip-path:\s*inset\(50%\)/);
    expect(hidden).not.toMatch(/display:\s*none/);
  });

  it("keeps a step's fold of a message it states and a stop of the turn out of sight", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    add(state, {
      id: 91,
      seq: 91,
      at: started + 365_000,
      kind: "session",
      step: 7,
      summary: "Agent stopped",
      detail: { kind: "session", phase: "stop", reason: null },
    });
    const { container } = mountSession(state);
    expect(
      row(container, 7).querySelector(".session-step-details")?.hasAttribute("data-said"),
    ).toBe(true);
  });

  it("keeps a `Raw events` fold of starts, stops and models out of sight", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    add(state, {
      id: 92,
      seq: 92,
      at: started + 5_000,
      kind: "model",
      summary: "Model claude-sonnet-5",
      detail: { kind: "model", from: null, to: "claude-sonnet-5", reason: null },
    });
    const { container } = mountSession(state);
    const raw = container.querySelector(".session-raw") as HTMLElement;
    expect(raw.hasAttribute("data-said")).toBe(true);
  });
});

describe("N4-P2-2: the stuck prompt line hides what is just under it", () => {
  it("covers the gap under the line with the timeline's background, the rule at its bottom", () => {
    const rule = webview.match(/\.session-episode-rule \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/top: 100%;/);
    expect(rule).toMatch(/height: var\(--session-episode-cover\);/);
    expect(rule).toMatch(/--session-episode-cover: 6px;/);
    expect(rule).toMatch(/background: var\(--session-timeline-background\);/);
    expect(rule).toMatch(/border-bottom: 1px solid var\(--session-border\);/);
    // It shows only while the line is stuck at the top.
    expect(rule).toMatch(/display: none;/);
    expect(webview).toMatch(
      /@container scroll-state\(stuck: top\) \{\s*\.session-episode-rule \{\s*display: block;/,
    );
  });
});
