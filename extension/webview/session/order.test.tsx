// @vitest-environment jsdom
// The order of the timeline's rows (docs/extension.md sections 6.4 and 15.5): what happened in one
// second, also in one millisecond, stands in the order the host stored it, and `Back at …` stands
// before the first thing that came after the return. The
// events and steps are those a real host stored for a Codex session with an edit in every turn.
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Episode, EventDetail, JournalEvent, Session } from "../../src/shared/journal";
import type { HostView, SessionWindowState } from "../../src/shared/messages";
import type { PlanItem, Step } from "../../src/shared/session";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const STARTED = new Date(2026, 2, 4, 15, 40, 22).getTime();
const PATH = "src/checkout/retry.ts";

interface Given {
  /** Milliseconds between the edit of a turn and the reply after it. */
  gap?: number;
  /** The row of the newest edit, `EDITING NOW`. */
  editing?: boolean;
  /** The link to desktop came back after the event `after`. */
  after?: number;
}

/** Two turns, each: the prompt, one edit, the reply, and that no check ran after the edit. */
function turns({ gap = 0, editing = false, after }: Given = {}): SessionWindowState {
  const state = structuredClone(windowFixture());
  const selected = state.selected!;
  const { session } = selected;
  const events: JournalEvent[] = [];
  const steps: Step[] = [];
  const episodes: Episode[] = [];
  const add = (
    id: number,
    episode: number | null,
    at: number,
    detail: EventDetail,
    step?: number,
  ) =>
    events.push({
      ...selected.events[0]!,
      id,
      seq: id,
      session: session.id,
      episode,
      at,
      actor: "codex",
      kind: detail.kind,
      detail,
      summary: detail.kind === "prompt" ? `Prompt: ${detail.text}` : detail.kind,
      summaryCode: null,
      step: step ?? null,
    });
  const say = (id: number, over: Partial<Step>) =>
    steps.push({ ...selected.steps[0]!, items: [], events: [], textCode: null, id, ...over });
  add(1, null, STARTED, { kind: "session", phase: "start" } as EventDetail);
  for (const turn of [0, 1]) {
    const episode = 21 + turn;
    const at = STARTED + turn * 4000;
    const id = 10 * (turn + 1);
    const limit = 3 + turn;
    const first = 3 * turn + 1;
    episodes.push({
      ...selected.episodes[0]!,
      id: episode,
      number: episode,
      title: `Raise the limit to ${limit}`,
      instruction: id,
      via: "lemon",
      started: at,
    });
    add(id, episode, at, { kind: "prompt", text: `Raise the limit to ${limit}`, via: "lemon" });
    // The fact that opens the turn; the edit's own step is this one, the newest when it was stored.
    say(first, {
      episode,
      at,
      kind: "progress",
      provenance: "fact",
      text: `You said: Raise the limit to ${limit}`,
      events: [id],
    });
    const edited = at + 574;
    add(
      id + 2,
      episode,
      edited,
      { kind: "edit", path: PATH, added: 2, removed: 2, version: limit },
      first,
    );
    say(first + 1, { episode, at: edited + gap, kind: "done", text: `The limit is ${limit}.` });
    say(first + 2, {
      episode,
      at: edited + gap,
      kind: "next",
      provenance: "inference",
      text: "Not verified: no check ran after the last edit",
    });
    add(
      id + 5,
      episode,
      edited + gap,
      { kind: "message", text: `The limit is ${limit}.`, phase: "final" },
      first + 1,
    );
  }
  Object.assign(selected, { events, steps, episodes, approvals: [], risk: [], decisions: [] });
  if (!editing) selected.editingNow = null;
  else {
    const newest = events.filter(({ detail }) => detail.kind === "edit").at(-1)!;
    selected.editingNow = {
      ...selected.editingNow!,
      event: newest.id,
      episode: newest.episode,
      at: newest.at,
      path: PATH,
      version: 4,
    };
  }
  if (after !== undefined) {
    const at = STARTED - 17_000;
    state.hosts.push({
      id: "desktop",
      label: "desktop",
      fingerprint: null,
      state: "connected",
      rttMs: 2,
      lostAt: null,
      retryInMs: null,
      attempt: null,
      events: { received: 40, waiting: false, last: at },
      clockOffsetMs: 0,
      back: { at, awayMs: 7000, missed: 3, after },
      reconciled: null,
    } as HostView);
    selected.host = "desktop";
    session.host = "desktop";
  }
  return state;
}

/** What each row of the turn says, in order. */
function rows(turn: number): string[] {
  const fold = document.querySelectorAll(".session-episode:not(.session-unassigned)")[turn]!;
  return Array.from(fold.querySelectorAll(".lm-steps > li"), (row) =>
    (row.querySelector(".lm-step-kind")?.textContent ?? row.textContent!).trim(),
  );
}

describe("what happened in one second stands in the order it happened", () => {
  it.each([0, 1])("an edit before the reply that followed it %i ms later", (gap) => {
    mountSession(turns({ gap }));
    for (const turn of [0, 1])
      expect(rows(turn)).toEqual([
        "PROGRESS",
        expect.stringContaining(`Edited ${PATH} (+2 −2)`),
        "DONE",
        "NEXT",
      ]);
  });

  it("the newest edit too, which is the row EDITING NOW", () => {
    mountSession(turns({ editing: true }));
    expect(rows(1)).toEqual(["PROGRESS", "EDITING NOW", "DONE", "NEXT"]);
  });

  it("a change the command scan stored late, after the result of its command and before the reply", () => {
    const state = turns();
    const selected = state.selected!;
    const at = selected.events.find((event) => event.id === 12)!.at;
    const command = { ...selected.events.find((event) => event.id === 12)! };
    command.detail = {
      kind: "command",
      command: "npm run format",
      exitCode: 0,
      failed: false,
      check: true,
      output: "",
      durationMs: 10,
      declined: false,
    } as EventDetail;
    command.kind = "command";
    // The fact of the command is stored after it, the reply next, the change of the scan last.
    selected.steps = selected.steps
      .filter((step) => step.episode === 21)
      .flatMap((step) =>
        step.kind === "done"
          ? [
              {
                ...step,
                id: 2,
                kind: "verify",
                provenance: "fact",
                text: "npm run format passed",
                textCode: null,
                events: [12],
              } as Step,
              { ...step, id: 3 },
            ]
          : step.kind === "next"
            ? []
            : [step],
      );
    selected.episodes = selected.episodes.slice(0, 1);
    selected.events = selected.events
      .filter((event) => event.episode === 21 && event.id !== 12 && event.id !== 15)
      .concat(command, {
        ...selected.events.find((event) => event.id === 15)!,
        step: 3,
      })
      .concat({
        ...selected.events.find((event) => event.id === 12)!,
        id: 18,
        seq: 18,
        at,
        step: 1,
        detail: {
          kind: "edit",
          path: PATH,
          added: 2,
          removed: 2,
          version: 3,
          via: 12,
        } as unknown as EventDetail,
      });
    mountSession(state);
    expect(rows(0)).toEqual([
      "PROGRESS",
      "VERIFY",
      expect.stringContaining(`Edited ${PATH} (+2 −2)`),
      "DONE",
    ]);
  });
});

/** The time each row of the turn shows, "" for a blank cell. */
function times(turn: number): string[] {
  const fold = document.querySelectorAll(".session-episode:not(.session-unassigned)")[turn]!;
  return Array.from(fold.querySelectorAll(".lm-steps > li > time.lm-step-time"), (time) =>
    time.classList.contains("lm-step-time-same") ? "" : time.textContent!,
  );
}

describe("what the host stored late stands at its time", () => {
  /**
   * The turn of a recorded demo: a check fails and its approval is stated only when the call ends,
   * another way is tried after a refusal, the check passes, and LEMON concludes `FIXED` before it
   * states the result `FIXED` rests on.
   */
  function recorded(): SessionWindowState {
    const state = turns();
    const selected = state.selected!;
    const [turn] = selected.episodes;
    const template = selected.steps[0]!;
    const step = (id: number, seconds: number, over: Partial<Step>): Step => ({
      ...template,
      id,
      seq: 100 + id,
      episode: turn!.id,
      at: STARTED + seconds * 1000,
      provenance: "fact",
      source: "event",
      events: [],
      ...over,
    });
    const command = (id: number, seconds: number, exitCode: number): JournalEvent => ({
      ...selected.events[0]!,
      id,
      seq: id,
      episode: turn!.id,
      at: STARTED + seconds * 1000,
      kind: "command",
      summary: "Ran npm test",
      summaryCode: null,
      call: `call-${id}`,
      step: null,
      detail: {
        kind: "command",
        command: "npm test",
        exitCode,
        failed: exitCode !== 0,
        check: true,
        output: "",
        durationMs: 1000,
        declined: false,
      } as EventDetail,
    });
    selected.episodes = [turn!];
    selected.events = selected.events
      .filter((event) => event.id === 1 || event.id === 10)
      .concat(command(12, 9, 1), command(30, 47, 0));
    selected.steps = [
      step(2, 9, { kind: "verify", text: "npm test failed (exit 1)", events: [12] }),
      step(3, 8, { kind: "progress", text: "You approved Run npm test" }),
      step(4, 46, { kind: "progress", text: "You approved Run npm test again" }),
      step(5, 47, {
        kind: "fixed",
        text: "Fixed: npm test passes after editing 1 file (retry.ts)",
        provenance: "inference",
        source: "rule:fixed",
        events: [12, 20, 30],
      }),
      step(6, 33, {
        kind: "decision",
        text: "Tried another way after you declined Run npm install",
        provenance: "inference",
        source: "rule:retry-after-deny",
      }),
      step(7, 47, { kind: "verify", text: "npm test passed", events: [30] }),
    ];
    return state;
  }

  it("by time, and a result before what LEMON concludes from it", () => {
    mountSession(recorded());
    expect(rows(0)).toEqual(["PROGRESS", "VERIFY", "DECISION", "PROGRESS", "VERIFY", "FIXED"]);
    expect(times(0)).toEqual(["00:08", "00:09", "00:33", "00:46", "00:47", ""]);
  });

  it("with the edit of a failed check between the two, as a row of its own", () => {
    const state = recorded();
    const selected = state.selected!;
    selected.events.push({
      ...selected.events.find((event) => event.id === 12)!,
      id: 20,
      seq: 20,
      at: STARTED + 40_000,
      kind: "edit",
      call: null,
      // The newest step when it was stored: the approval that was stated late, of 00:08.
      step: 3,
      detail: { kind: "edit", path: PATH, added: 2, removed: 2, version: 3 } as EventDetail,
    });
    selected.events.sort((a, b) => a.id - b.id);
    selected.steps.find((step) => step.id === 3)!.events = [11];
    mountSession(state);
    expect(rows(0)).toEqual([
      "PROGRESS",
      "VERIFY",
      "DECISION",
      expect.stringContaining(`Edited ${PATH} (+2 −2)`),
      "PROGRESS",
      "VERIFY",
      "FIXED",
    ]);
    expect(times(0)).toEqual(["00:08", "00:09", "00:33", "00:40", "00:46", "00:47", ""]);
  });

  it("among the raw events after the newest step and in all events", () => {
    const state = turns();
    const selected = state.selected!;
    const last = selected.events.find((event) => event.id === 25)!;
    const read = (id: number, ms: number): JournalEvent => ({
      ...last,
      id,
      seq: id,
      at: last.at + ms,
      kind: "read",
      summary: "Read a file",
      step: null,
      detail: { kind: "read", paths: [`src/read-${id}.ts`] } as EventDetail,
    });
    // The transcript told of the earlier read after the hook told of the later one.
    selected.events.push(read(26, 5000), read(27, 2000));
    mountSession(state);
    const listed = (scope: string) =>
      Array.from(document.querySelectorAll(`${scope} li[data-event-id]`), (row) =>
        row.getAttribute("data-event-id"),
      );
    expect(listed(".session-episode:not(.session-unassigned) > .session-events")).toEqual([
      "27",
      "26",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    expect(listed(".session-timeline").slice(-3)).toEqual(["25", "27", "26"]);
  });
});

describe("the plan of an agent that sent it once (fault 22)", () => {
  const items = (first: PlanItem["status"]): PlanItem[] => [
    { text: "Raise the limit", status: first, source: "report_step" },
    { text: "Run npm test", status: "pending", source: "report_step" },
  ];
  /** Two turns; the first one states a plan and never comes back to it. */
  const planned = (over: Partial<Session> = {}, stated: Partial<Step>[] = [{}]) => {
    const state = turns();
    const { session, steps } = state.selected!;
    const now = { ...session.now!, activity: "idle" as const };
    const process = { ...session.process!, state: over.state ?? "running" };
    Object.assign(session, { state: "running", plan: items("in_progress"), now, process, ...over });
    stated.forEach((extra, index) =>
      steps.push({
        ...steps[0]!,
        id: 900 + index,
        at: STARTED + 100,
        kind: "plan",
        provenance: "claim",
        source: "report_step",
        text: "Raise the limit, then run npm test",
        items: items("in_progress"),
        events: [],
        ...extra,
      }),
    );
    return mountSession(state);
  };
  const panel = (view: ReturnType<typeof mountSession>) =>
    view.container.querySelector("section.lm-plan") as HTMLElement;
  const count = (view: ReturnType<typeof mountSession>) =>
    panel(view).querySelector(".lm-plan-count")!.textContent;

  it("says what it marked once its turn ended, in the panel and in the plan's row", () => {
    const view = planned();
    expect(count(view)).toBe("Ended with 0 of 2 marked done");
    expect(view.container.querySelectorAll(".codicon-modifier-spin.codicon-loading")).toHaveLength(
      0,
    );
    const row = view.container.querySelector('[data-step="900"] .lm-step-items')!;
    expect(row.querySelector('[data-status="in_progress"] .lm-sr')!.textContent).toBe(
      "not marked done: ",
    );
  });

  it("counts again when a later instruction states a plan of its own", () => {
    const later = { at: STARTED + 1_000_000, episode: 2 };
    const view = planned({}, [{}, later]);
    expect(count(view)).toBe("0 of 2 done");
    expect(panel(view).querySelector(".codicon-modifier-spin")).toBeTruthy();
  });

  it("says it of a session that is idle or ended without a last word too", () => {
    const open = [{ at: STARTED + 1_000_000 }];
    expect(count(planned({ state: "running" }, open))).toBe("0 of 2 done");
    cleanup();
    expect(count(planned({ state: "paused" }, open))).toBe("0 of 2 done");
    cleanup();
    expect(count(planned({ state: "idle" }, open))).toBe("Ended with 0 of 2 marked done");
    cleanup();
    expect(count(planned({ state: "ended", ended: STARTED + 2_000_000 }, open))).toBe(
      "Ended with 0 of 2 marked done",
    );
  });
});

describe("a step from before the first prompt", () => {
  /** A plan the agent told 2 s into the session, before it had an instruction. */
  function early(): SessionWindowState {
    const state = turns();
    const selected = state.selected!;
    selected.session.started = STARTED;
    for (const event of selected.events) if (event.episode !== null) event.at += 60_000;
    for (const step of selected.steps) step.at += 60_000;
    for (const episode of selected.episodes) episode.started += 60_000;
    selected.steps.push(
      {
        ...selected.steps[0]!,
        id: 90,
        episode: 0,
        at: STARTED + 9000,
        kind: "progress",
        provenance: "claim",
        text: "Reading the client first",
        events: [],
      },
      {
        ...selected.steps[0]!,
        id: 91,
        episode: 0,
        at: STARTED + 2000,
        kind: "plan",
        provenance: "claim",
        text: "Find the limit, then raise it",
        events: [],
      },
    );
    return state;
  }

  /** The rows that stand in the timeline itself, under no heading. */
  const above = () =>
    Array.from(document.querySelectorAll(".session-timeline > .lm-steps > li"), (row) => ({
      kind: row.querySelector(".lm-step-kind")?.textContent,
      time: row.querySelector(".lm-step-time")!.textContent,
      text: row.querySelector(".lm-step-text")?.textContent,
    }));

  it("has a row above the heading of that prompt", () => {
    mountSession(early());
    expect(above()).toEqual([
      { kind: "PLAN", time: "00:02", text: "Find the limit, then raise it" },
      { kind: "PROGRESS", time: "00:09", text: "Reading the client first" },
    ]);
    const list = document.querySelector(".session-timeline > .lm-steps")!;
    const heading = document.querySelector(".session-episode:not(.session-unassigned)")!;
    expect(list.compareDocumentPosition(heading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(rows(0)).toEqual(["PROGRESS", expect.any(String), "DONE", "NEXT"]);
  });

  it("holds the events it rests on, and the fold of the others keeps the rest", () => {
    const state = early();
    const selected = state.selected!;
    const read: JournalEvent = {
      ...selected.events[0]!,
      id: 2,
      seq: 2,
      at: STARTED + 1500,
      kind: "read",
      detail: { kind: "read", paths: [PATH] } as EventDetail,
    };
    selected.events.splice(1, 0, read);
    selected.steps.at(-1)!.events = [2];
    mountSession(state);
    const [plan] = document.querySelectorAll(".session-timeline > .lm-steps > li");
    expect(plan!.querySelector("[data-events]")!.getAttribute("data-events")).toBe("2");
    const fold = document.querySelector(".session-unassigned")!;
    expect(fold.querySelectorAll("[data-event-id]")).toHaveLength(1);
  });

  it("stands among the events of a session that has no prompt at all", () => {
    const state = early();
    const selected = state.selected!;
    selected.episodes = [];
    selected.steps = selected.steps.filter((step) => step.episode === 0);
    selected.events = [
      {
        ...selected.events[0]!,
        id: 3,
        seq: 3,
        at: STARTED + 5000,
        kind: "read",
        detail: { kind: "read", paths: [PATH] } as EventDetail,
      },
    ];
    mountSession(state);
    expect(above().map((row) => row.time)).toEqual(["00:02", "00:05", "00:09"]);
    expect(above().map((row) => row.kind)).toEqual(["PLAN", undefined, "PROGRESS"]);
  });
});

describe("a time equal to the row above is left blank", () => {
  it("in the row of an event among the steps, and in the step after it", () => {
    mountSession(turns());
    expect(times(1)).toEqual(["00:00", "", "", ""]);
  });

  it("in EDITING NOW and the step after it", () => {
    mountSession(turns({ editing: true }));
    expect(times(1)).toEqual(["00:00", "", "", ""]);
  });

  it("and written again under the note of the return, and where it changes", () => {
    mountSession(turns({ after: 20 }));
    expect(times(1)).toEqual(["00:00", "00:00", "", ""]);
    cleanup();
    mountSession(turns({ gap: 700 }));
    expect(times(1)).toEqual(["00:00", "", "00:01", ""]);
  });
});

describe("`Back at …` stands before the first thing that came after the return", () => {
  /** The prompts, the note and the rows of the turns, in the order of the page. */
  const page = () =>
    Array.from(
      document.querySelectorAll(
        ".session-episode:not(.session-unassigned) > summary, [data-link-marker], .lm-steps > .lm-step",
      ),
      (item) =>
        item.matches("[data-link-marker]")
          ? "Back"
          : item.matches("summary")
            ? "prompt"
            : (item.querySelector(".lm-step-kind")?.textContent ?? "edit"),
    );
  const turn = ["prompt", "PROGRESS", "edit", "DONE", "NEXT"];

  it("before both prompts of a session that began after it", () => {
    // Event 1 is the start of the session, which belongs to no prompt.
    mountSession(turns({ after: 0 }));
    expect(page()).toEqual(["Back", ...turn, ...turn]);
  });

  it("before the heading of the prompt that came first", () => {
    mountSession(turns({ after: 15 }));
    expect(page()).toEqual([...turn, "Back", ...turn]);
  });

  it("among the rows of a turn that ran while the link was down", () => {
    mountSession(turns({ after: 20 }));
    expect(page()).toEqual([...turn, "prompt", "PROGRESS", "Back", "edit", "DONE", "NEXT"]);
  });

  it("after a row from before the drop that only changed since", () => {
    const state = turns({ after: 15 });
    // The step of an event is set later, and the event then gets a new number of its journal.
    state.selected!.events.find((event) => event.id === 12)!.seq = 40;
    mountSession(state);
    expect(page()).toEqual([...turn, "Back", ...turn]);
  });

  it("before the earliest of them, whichever of them was stored first", () => {
    const state = turns({ after: 15, gap: 700 });
    // The reply of the turn was stored before its prompt and its edit.
    const selected = state.selected!;
    selected.events = selected.events.map((event) =>
      event.id === 25 ? { ...event, id: 18 } : event,
    );
    mountSession(state);
    expect(page()).toEqual([...turn, "Back", ...turn]);
    cleanup();
    const during = turns({ after: 20, gap: 700 });
    during.selected!.events = during.selected!.events.map((event) =>
      event.id === 25 ? { ...event, id: 21 } : event,
    );
    mountSession(during);
    expect(page()).toEqual([...turn, "prompt", "PROGRESS", "Back", "edit", "DONE", "NEXT"]);
  });

  it("after the newest row when nothing came since", () => {
    mountSession(turns({ after: 25 }));
    expect(page()).toEqual([...turn, ...turn, "Back"]);
  });

  it("and at the same place among all events", () => {
    mountSession(turns({ after: 15 }));
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    const rows = Array.from(
      document.querySelectorAll(".session-timeline li[data-event-id], [data-link-marker]"),
      (row) => row.getAttribute("data-event-id") ?? "Back",
    );
    expect(rows).toEqual(["1", "10", "12", "15", "Back", "20", "22", "25"]);
  });
});

describe("one reply is one row (section 6.4)", () => {
  const REPLY = "The limit is 3 now.";
  type Claim = [Step["kind"], string];

  /**
   * One turn whose reply came after a fact: the host stores the reply before the steps it reads from
   * it, so the reply belongs to that fact. `after` is the check that ran, or the message that opened
   * the turn (`You said: …`, no row of its own) with the edit made since.
   */
  const replied = (
    reply: string,
    claims: Claim[],
    { after = "check", subagent }: { after?: "check" | "prompt"; subagent?: string } = {},
  ) => {
    const state = turns();
    const selected = state.selected!;
    const [turn] = selected.episodes;
    const at = STARTED + 9000;
    const base = { ...selected.events[0]!, episode: turn!.id, at };
    const step = { ...selected.steps[0]!, items: [], events: [], episode: turn!.id, at };
    const test = {
      kind: "command",
      command: "npm test",
      exitCode: 0,
      failed: false,
      check: true,
      output: "",
      durationMs: 1000,
      declined: false,
    } as EventDetail;
    const message = {
      kind: "message",
      text: reply,
      phase: "final",
      ...(subagent ? { subagent } : {}),
    } as EventDetail;
    selected.episodes = [turn!];
    selected.events = selected.events.filter(
      (event) => event.id === 10 || (event.id === 12 && after === "prompt"),
    );
    if (after === "check")
      selected.events.push({ ...base, id: 30, seq: 30, detail: test, summary: "Ran npm test" });
    const owner = after === "check" ? 2 : 1;
    selected.events.push({
      ...base,
      id: 31,
      seq: 31,
      detail: message,
      summary: `Replied: ${reply}`,
      step: owner,
    });
    selected.steps = [
      selected.steps[0]!,
      ...(after === "check"
        ? [{ ...step, id: 2, kind: "verify" as const, text: "npm test passed", events: [30] }]
        : []),
      ...claims.map(([kind, text], index) => ({
        ...step,
        id: 3 + index,
        kind,
        text,
        provenance: "claim" as const,
        source: "final",
      })),
    ];
    selected.steps[0]!.textCode = {
      code: "steps.fact.said",
      args: { text: "Raise the limit to 3" },
      text: "You said: Raise the limit to 3",
    };
    return state;
  };
  const REPEATS = ".session-step-details[data-said]";
  /** The rows a person sees: the fold of a step that says it all (`data-said`) is out of sight. */
  const rows = () =>
    [...document.querySelectorAll(".session-timeline .lm-steps > li")].map((row) => {
      const shown = row.cloneNode(true) as HTMLElement;
      if (shown.querySelector(REPEATS)) shown.querySelector(".lm-step-events")?.remove();
      return shown.textContent;
    });
  /** The folds that offer an event the row does not say. */
  const folds = () =>
    [...document.querySelectorAll(".lm-step-events, .session-raw:not([data-said])")].filter(
      (fold) => !fold.parentElement?.querySelector(`:scope > ${REPEATS}`),
    ).length;

  it.each([
    ["check", "done"],
    ["check", "next"],
    ["check", "progress"],
    ["prompt", "done"],
  ] as const)("after a %s it stands once, as the %s row made of it", (after, kind) => {
    const view = mountSession(replied(REPLY, [[kind, REPLY]], { after }));
    for (const language of ["en", "ko"] as const) {
      view.language(language);
      expect(rows().filter((row) => row.includes(REPLY))).toHaveLength(1);
      expect(rows().join("\n")).not.toMatch(/Replied:|답변:/);
      // Nor does a fold offer it: that it repeats the row is known.
      expect(folds()).toBe(0);
    }
    view.language("en");
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    expect(document.querySelector('[data-event-id="31"]')!.textContent).toContain(REPLY);
  });

  it.each(["check", "prompt"] as const)(
    "after a %s a reply that says more than its DONE keeps its row",
    (after) => {
      const longer = `${REPLY} The export still writes 2.`;
      mountSession(replied(longer, [["done", REPLY]], { after }));
      expect(rows().filter((row) => row.includes(`Replied: ${longer}`))).toHaveLength(1);
    },
  );

  it.each([" ", "\n\n"])(
    "a NEXT that lists no event has the reply it was made of (between its sentences: %j)",
    (between) => {
      const [first, second] = ["The comment is in.", "I'll wait for your next message."];
      // The host writes the words of a step on one line (section 9.3).
      mountSession(replied(`${first}${between}${second}`, [["next", `${first} ${second}`]]));
      const said = rows().filter((row) => row.includes(second!));
      expect(said).toHaveLength(1);
      expect(said[0]).toContain("NEXT");
      expect(said[0]).toContain("Agent claim");
      expect(folds()).toBe(0);
    },
  );

  it("two sentences are two rows, and the same words in two episodes stay two", () => {
    const view = mountSession(replied(REPLY, [["next", "Next I look at the export."]]));
    expect(rows().filter((row) => row.includes(REPLY))).toHaveLength(1);
    expect(rows().filter((row) => row.includes("the export"))).toHaveLength(1);
    const state = replied(REPLY, [["done", REPLY]]);
    const { episodes, events, steps } = state.selected!;
    episodes.push({ ...episodes[0]!, id: 99, number: 99, instruction: null, started: STARTED });
    events.push({ ...events.at(-1)!, id: 41, seq: 41, episode: 99, step: null });
    steps.push({ ...steps.at(-1)!, id: 42, episode: 99 });
    view.update(state);
    expect(rows().filter((row) => row.includes(REPLY))).toHaveLength(2);
    expect(rows().join("\n")).not.toContain("Replied:");
  });

  it("a sub-agent's message in the same words is another one and keeps its row", () => {
    mountSession(replied(REPLY, [["done", REPLY]], { subagent: "task-1" }));
    expect(rows().filter((row) => row.includes(REPLY))).toHaveLength(2);
  });

  it("a reply no step was made of keeps its row", () => {
    mountSession(replied(REPLY, []));
    expect(rows().filter((row) => row.includes(`Replied: ${REPLY}`))).toHaveLength(1);
  });
});
