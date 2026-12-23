// @vitest-environment jsdom
// The timeline after the third B15 audit (G8-STEPPOL-1): a recorded command's result sits under
// the step that ran it, LEMON's own retry reads as LEMON's, one Fact icon and one time format
// across every page, and the folds that only repeat their row stay out of sight.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Coded, JournalEvent } from "../../src/shared/journal";
import type { SessionWindowState } from "../../src/shared/messages";
import type { Approval, Step } from "../../src/shared/session";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const webview = readFileSync(join(process.cwd(), "extension/webview/webview.css"), "utf8");

/** An event of the fixture's episode, after its events: `step` is what the host linked by order. */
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

const coded = (code: string, args: Coded["args"], text: string): Coded => ({ code, args, text });

const row = (container: HTMLElement, step: number) =>
  container.querySelector(`[data-step="${step}"]`) as HTMLElement;

describe("P2-5: an event sits under the step that states it, by ID", () => {
  it("puts a check's command under its VERIFY, not the step stored before it", () => {
    const state = windowFixture();
    // session-recorded: the host stored the command before its VERIFY fact, so the command's own
    // `step` is the DECISION above; the VERIFY lists it.
    const events = state.selected!.events;
    state.selected!.events = events.map((event) =>
      event.id === 4 ? { ...event, step: 3 } : event,
    );
    const { container } = mountSession(state);
    const folded = row(container, 4).querySelectorAll(".lm-step-events li");
    expect(
      [...folded].map((li) => li.getAttribute("data-event-id") ?? li.textContent),
    ).toHaveLength(1);
    expect(folded[0]?.textContent).toContain("Ran npm test");
    expect(row(container, 4).querySelector(".session-step-details")?.textContent).toContain(
      "Exit 1",
    );
    // The DECISION keeps its own decision and nothing more.
    expect(row(container, 3).querySelectorAll(".lm-step-events li")).toHaveLength(1);
    expect(row(container, 3).querySelector(".lm-step-events")?.textContent).not.toContain("npm");
    // The VERIFY states its command: its fold stays out of sight.
    expect(
      row(container, 4).querySelector(".session-step-details")?.hasAttribute("data-said"),
    ).toBe(true);
  });

  it("puts the request and the write of an approval under `You approved`, in the person's language", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    const title = coded(
      "approval.title.write",
      { path: "approved.txt", count: 1 },
      "Write approved.txt (new file, 1 line)",
    );
    state.selected!.approvals = [
      {
        ...(state.selected!.approvals[0] ?? {}),
        id: "w1",
        session: 1,
        episode: 14,
        kind: "edit",
        toolName: "Write",
        title,
        state: "approved",
        decision: "allow",
      } as Approval,
    ];
    add(state, {
      id: 60,
      seq: 60,
      at: started + 380_000,
      kind: "approval",
      call: "toolu_1",
      step: 7,
      summary: "Approval requested",
      detail: { kind: "approval", approval: "w1", phase: "requested", decision: null },
    });
    add(state, {
      id: 61,
      seq: 61,
      at: started + 381_000,
      kind: "approval",
      call: "toolu_1",
      step: 7,
      summary: "Approval allowed",
      detail: { kind: "approval", approval: "w1", phase: "decided", decision: "allow" },
    });
    add(state, {
      id: 62,
      seq: 63,
      at: started + 382_000,
      kind: "edit",
      call: "toolu_1",
      step: 7,
      summary: "Wrote approved.txt",
      detail: {
        kind: "edit",
        path: "approved.txt",
        added: 1,
        removed: 0,
        version: 9,
      },
    });
    addStep(state, {
      id: 8,
      at: started + 381_500,
      kind: "progress",
      provenance: "fact",
      source: "event",
      text: "You approved Write approved.txt (new file, 1 line)",
      textCode: coded(
        "steps.fact.approved",
        { title: "Write approved.txt (new file, 1 line)" },
        "You approved Write approved.txt (new file, 1 line)",
      ),
      events: [61],
    });
    const view = mountSession(state);
    const approved = row(view.container, 8);
    expect(approved.querySelectorAll(".lm-step-events li")).toHaveLength(3);
    expect(row(view.container, 7).querySelector(".lm-step-events")).toBeNull();
    expect(approved.querySelector(".session-step-details")?.hasAttribute("data-said")).toBe(true);
    // N4-P2-5: the request reads as words of the sentence, not as a title glued after it.
    expect(approved.querySelector(".lm-step-text")?.textContent).toBe(
      "You allowed it to write approved.txt (new file, 1 line)",
    );
    // P1-5: the title is the approval card's, in Korean too.
    view.language("ko");
    expect(row(view.container, 8).querySelector(".lm-step-text")?.textContent).toBe(
      "approved.txt 작성 (새 파일, 1줄) 요청을 승인했습니다",
    );
  });

  it("titles a declined call that no approval names from the call, in the person's language", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    add(state, {
      id: 64,
      seq: 64,
      at: started + 380_000,
      kind: "command",
      call: "toolu_2",
      step: 7,
      summary: "Declined touch blocked.txt",
      detail: {
        kind: "command",
        command: "touch blocked.txt",
        exitCode: null,
        failed: false,
        check: false,
        output: "",
        durationMs: null,
        declined: true,
      },
    });
    addStep(state, {
      id: 8,
      at: started + 380_500,
      kind: "progress",
      provenance: "fact",
      source: "event",
      text: "You declined Run touch blocked.txt",
      textCode: coded(
        "steps.fact.declined",
        { title: "Run touch blocked.txt" },
        "You declined Run touch blocked.txt",
      ),
      events: [64],
    });
    const view = mountSession(state);
    const text = () => row(view.container, 8).querySelector(".lm-step-text")?.textContent;
    // N4-P2-5: `declined to run …`, not `declined Run …`.
    expect(text()).toBe("You declined to run touch blocked.txt");
    view.language("ko");
    expect(text()).toBe("touch blocked.txt 실행 요청을 거부했습니다");
  });
});

describe("N-P2-3: a fold that only repeats its row stays out of sight", () => {
  it("does not fold the edit of EDITING NOW under a step as well", () => {
    const state = windowFixture();
    // The host linked the edit to the newest step stored before it.
    state.selected!.events = state.selected!.events.map((event) =>
      event.id === 5 ? { ...event, step: 7 } : event,
    );
    const { container } = mountSession(state);
    expect(container.querySelector(".session-step-editing")).toBeTruthy();
    expect(row(container, 7).querySelector(".lm-step-events")).toBeNull();
  });

  it("keeps `Raw events` out of sight while it holds only token counts", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    const usage = {
      kind: "usage",
      input: 27_000,
      output: 616,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      costUsd: null,
      model: "claude-haiku-5-5",
    } as const;
    add(state, { id: 70, seq: 70, at: started + 100_000, kind: "usage", detail: usage });
    const first = mountSession(state);
    const raw = first.container.querySelector("details.session-raw") as HTMLDetailsElement;
    expect(raw.textContent).toContain("Raw events");
    expect(raw.hasAttribute("data-said")).toBe(true);
    first.unmount();
    // A raw event that says something of its own keeps the fold in sight.
    add(state, {
      id: 71,
      seq: 71,
      at: started + 101_000,
      kind: "tool",
      summary: "Used Grep",
      detail: { kind: "tool", name: "Grep", input: null } as JournalEvent["detail"],
    });
    const second = mountSession(state);
    const shown = second.container.querySelector("details.session-raw") as HTMLDetailsElement;
    expect(shown.hasAttribute("data-said")).toBe(false);
    // Out of sight, not out of reach.
    const hidden = webview.match(
      /\.session-raw\[data-said\]:not\(\[open\]\):not\(:focus-within\) \{[^}]*\}/,
    )?.[0];
    expect(hidden).toMatch(/clip-path:\s*inset\(50%\)/);
    expect(hidden).not.toMatch(/display:\s*none/);
  });

  it("counts the reply that DOING quotes as said", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    add(state, {
      id: 72,
      seq: 72,
      at: started + 191_000,
      kind: "message",
      step: 4,
      summary: "Replied",
      detail: { kind: "message", text: "All 43 tests pass.", phase: "final" },
    });
    const session = state.selected!.session;
    session.now = {
      ...session.now!,
      text: coded("now.done", { text: "All 43 tests pass." }, "Done: All 43 tests pass."),
    };
    const quoted = mountSession(state);
    const details = () =>
      row(quoted.container, 4).querySelector(".session-step-details") as HTMLElement;
    expect(details().hasAttribute("data-said")).toBe(true);
    quoted.unmount();
    // A reply DOING does not quote says more than the VERIFY line: it is a row of its own after
    // the step, not a fold under a line that does not speak of it, so the step's fold, which only
    // repeats the line, stays out of sight (N-P2-3, session-recorded-*.png).
    session.now = { ...session.now, text: coded("now.idle", {}, "Idle") };
    const other = mountSession(state);
    const otherDetails = row(other.container, 4).querySelector(".session-step-details");
    expect(otherDetails?.hasAttribute("data-said")).toBe(true);
    expect(row(other.container, 4).querySelector('[data-event-id="72"]')).toBeNull();
    const reply = other.container.querySelector<HTMLElement>(
      '.lm-steps > li.session-step-event[data-event-id="72"]',
    );
    expect(reply?.textContent).toContain("All 43 tests pass.");
    expect(reply?.previousElementSibling).toBe(row(other.container, 4));
  });
});

describe("N3-P2-22: LEMON's own retry reads as LEMON's", () => {
  it("writes `LEMON asked again` for the retry and `You said` for the person, in both languages", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    const retry = "npm test failed with exit 1 in your worktree. Fix it and run it again.";
    addStep(state, {
      id: 8,
      at: started + 400_000,
      kind: "progress",
      provenance: "fact",
      source: "event",
      text: `LEMON asked again: ${retry}`,
      textCode: coded("steps.fact.lemonAsked", { text: retry }, `LEMON asked again: ${retry}`),
    });
    addStep(state, {
      id: 9,
      at: started + 410_000,
      kind: "progress",
      provenance: "fact",
      source: "event",
      text: "You said: Keep the test as it is.",
      textCode: coded(
        "steps.fact.said",
        { text: "Keep the test as it is." },
        "You said: Keep the test as it is.",
      ),
    });
    const view = mountSession(state);
    const text = (step: number) =>
      row(view.container, step).querySelector(".lm-step-text")?.textContent;
    expect(text(8)).toBe(`LEMON asked again: “${retry}”`);
    expect(text(9)).toBe("You said: Keep the test as it is.");
    view.language("ko");
    expect(text(8)).toBe(`LEMON이 다시 요청함: “${retry}”`);
    expect(text(9)).toBe("직접 보낸 메시지: Keep the test as it is.");
  });
});

describe("a message that opens its episode is written once (section 6.4)", () => {
  const message = "Keep the test as it is.";
  /** The person's message and the host's fact of it; with `opens`, it opened an episode of its own. */
  function said(state: SessionWindowState, opens: boolean) {
    const selected = state.selected!;
    const first = selected.episodes[0]!;
    const at = first.started + 400_000;
    if (opens)
      selected.episodes = [
        { ...first, ended: at - 1, state: "done" },
        {
          ...first,
          id: 15,
          number: 15,
          instruction: 90,
          via: "steer",
          title: message,
          started: at,
        },
      ];
    const episode = opens ? 15 : first.id;
    const detail = { kind: "prompt", text: message, via: "steer" } as JournalEvent["detail"];
    add(state, { id: 90, seq: 90, at, episode, detail, summary: message });
    addStep(state, {
      id: 91,
      at,
      episode,
      kind: "progress",
      provenance: "fact",
      source: "event",
      events: [90],
      text: `You said: ${message}`,
      textCode: coded("steps.fact.said", { text: message }, `You said: ${message}`),
    });
    // The host links what comes next to the newest step, which is the fact of the message.
    return (id: number, detail: object, over: Partial<JournalEvent> = {}) =>
      add(state, {
        id,
        seq: id,
        at: at + id * 100,
        episode,
        step: 91,
        detail: detail as JournalEvent["detail"],
        ...over,
      });
  }
  const times = (container: HTMLElement) => container.textContent!.split(message).length - 1;
  const timeline = (container: HTMLElement) =>
    container.querySelector<HTMLElement>(".session-timeline")!;
  const shown = (container: HTMLElement, id: number) =>
    container.querySelector(`.lm-steps > li.session-step-event[data-event-id="${id}"]`);

  it("has no `You said` row under a heading that shows the message", () => {
    const state = windowFixture();
    const next = said(state, true);
    next(92, { kind: "message", text: "I leave the test alone." }, { summary: "I leave it." });
    const { container } = mountSession(state);
    expect(row(container, 91)).toBeNull();
    expect(times(timeline(container))).toBe(1);
  });

  it("keeps the row of a message inside an episode, whose heading shows another one", () => {
    const state = windowFixture();
    said(state, false);
    const { container } = mountSession(state);
    expect(row(container, 91).textContent).toContain(`You said: ${message}`);
  });

  it("keeps every event the row had under it: a row for what happened, the raw fold for the rest", () => {
    const state = windowFixture();
    const next = said(state, true);
    next(92, { kind: "command", command: "npm run lint", exitCode: 0, durationMs: 900 });
    next(93, { kind: "read", paths: ["src/tax.ts"] }, { files: ["src/tax.ts"] });
    next(94, { kind: "model", model: "claude-test-2" });
    const { container } = mountSession(state);
    expect(row(container, 91)).toBeNull();
    expect(shown(container, 92)).toBeTruthy();
    expect(shown(container, 93)).toBeTruthy();
    expect(shown(container, 94)).toBeNull();
    expect(container.querySelector('.session-raw[data-said] [data-event-id="94"]')).toBeTruthy();
  });

  it("writes the message under its heading when the episode has nothing else", () => {
    const state = windowFixture();
    said(state, true);
    state.selected!.session = { ...state.selected!.session, state: "ended", ended: state.now };
    state.selected!.editingNow = null;
    const { container } = mountSession(state);
    expect(row(container, 91)).toBeNull();
    const written = [...timeline(container).querySelectorAll(".session-instruction")];
    expect(written.at(-1)?.textContent).toBe(message);
  });
});

describe("K3-2 and N3-P2-24", () => {
  it("calls FIXED 해결됨 in Korean and gives Fact the check icon in the timeline", () => {
    const view = mountSession(windowFixture());
    expect(
      view.container.querySelector('[data-step="4"] .lm-prov-fact .codicon-check'),
    ).toBeTruthy();
    expect(view.container.querySelector(".lm-prov-fact .codicon-eye")).toBeNull();
    view.language("ko");
    expect(row(view.container, 6).querySelector(".lm-step-kind")?.textContent).toBe("해결됨");
  });
});

describe("P2-5: one time column", () => {
  it("writes an event's time as the steps write theirs, in the UI font", () => {
    const state = windowFixture();
    const started = state.selected!.events[0]!.at;
    // An event an hour and more into the episode, folded under its step.
    add(state, {
      id: 73,
      seq: 73,
      at: started + 3_725_000,
      kind: "message",
      step: 7,
      summary: "Replied",
      detail: { kind: "message", text: "Still on it.", phase: "commentary" },
    });
    const { container } = mountSession(state);
    const time = row(container, 7).querySelector(".lm-step-events time");
    expect(time?.textContent).toBe("1:02:05");
    expect(row(container, 7).querySelector(":scope > time")?.textContent).toBe("06:02");
    const column = webview.match(/\.session-step > time,\s*\.session-events time \{[^}]*\}/)?.[0];
    expect(column).toBeTruthy();
    expect(column).not.toMatch(/font-family/);
    expect(column).toMatch(/tabular-nums/);
  });
});
