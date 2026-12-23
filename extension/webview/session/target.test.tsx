// @vitest-environment jsdom
// Where a link leads in the timeline (docs/extension.md section 6.4): to the row of its event, in an
// episode it opens, in the page the window loads for it; and what is not loaded, which the timeline
// names and offers.
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Episode, JournalEvent } from "../../src/shared/journal";
import type { LinkTarget, SessionWindowState } from "../../src/shared/messages";
import type { RiskSignal, Step } from "../../src/shared/session";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const FIRST = 1;
const NEWEST = 1200;
const between = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

/** A session of 1200 events in three episodes; `loaded` are those the window has. */
function long(loaded: number[], over: Partial<NonNullable<SessionWindowState["selected"]>> = {}) {
  const state = windowFixture();
  const selected = state.selected!;
  const { started } = selected.session;
  const [episode] = selected.episodes as [Episode];
  const [event] = selected.events as [JournalEvent];
  const episodeOf = (id: number) => (id < 100 ? 14 : id < 700 ? 15 : 16);
  const make = (id: number): JournalEvent => ({
    ...event,
    id,
    seq: id,
    at: started + id * 1000,
    episode: episodeOf(id),
    step: null,
    call: null,
    summary: `Event ${id}`,
    summaryCode: null,
    detail: [1, 100, 700].includes(id)
      ? { kind: "prompt", text: `Prompt ${id}`, via: "agent-ui" }
      : { kind: "tool", name: "Tool", input: "", failed: false, declined: false },
  });
  const signal = (id: number): RiskSignal => ({
    ...selected.risk[0]!,
    id: `r${id}`,
    kind: "secret",
    text: { code: "none", args: {}, text: `Read .env.${id}` },
    event: id,
    approval: null,
    path: `.env.${id}`,
    command: null,
    at: started + id * 1000,
  });
  Object.assign(selected, {
    episodes: [FIRST, 100, 700].map((instruction, index) => ({
      ...episode,
      id: 14 + index,
      number: 14 + index,
      instruction,
      started: started + instruction * 1000,
      title: `Prompt ${instruction}`,
    })),
    events: loaded.map(make),
    steps: [],
    approvals: [],
    decisions: [],
    risk: [signal(5), signal(720)],
    editingNow: null,
    hasEarlier: loaded[0] !== FIRST,
    ...over,
  });
  return state;
}
const newest = () => long(between(701, NEWEST));
const target = (over: Partial<LinkTarget>): LinkTarget => ({
  id: 1,
  want: { event: 5 },
  event: null,
  state: "loading",
  reason: null,
  ...over,
});

const seen: Element[] = [];
beforeEach(() => {
  seen.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) {
    seen.push(this);
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

/** Each row is 20 px, 100 px below the top of a timeline of 60 px that is itself 40 px down. */
function placed(): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.matches(".session-timeline")
      ? new DOMRect(0, 40, 100, 60)
      : new DOMRect(0, 140 - timeline().scrollTop, 100, 20);
  });
}

const timeline = () => document.querySelector<HTMLElement>(".session-timeline")!;
const risk = (name: string) =>
  within(document.querySelector<HTMLElement>(".session-risk-region")!).getByRole("button", {
    name: new RegExp(name.replace(/\./g, "\\.")),
  });
const heading = (at: number) =>
  Array.from(document.querySelectorAll<HTMLDetailsElement>("details.session-episode"))[at]!;
/** The row the last link led to: the one that is marked, for a heading its episode. */
function led(): Element {
  const marked = document.querySelectorAll(".session-flash");
  expect(marked).toHaveLength(1);
  return marked[0]!.closest("summary")?.parentElement ?? marked[0]!;
}

describe("a click on a risk (sections 6.4 and 16.3)", () => {
  it("whose event is not loaded asks the window for it, says that it loads, and shows its row", () => {
    const view = mountSession(newest());
    fireEvent.click(risk(".env.5"));
    expect(view.posted).toContainEqual({
      type: "showEvent",
      host: "local",
      session: 1,
      target: { event: 5 },
    });
    expect(document.querySelector(".session-flash")).toBeNull();

    const waiting = newest();
    waiting.selected!.target = target({});
    view.update(waiting);
    expect(
      screen.getByText("Loading the events this link leads to…").closest("[role=status]"),
    ).toBeTruthy();

    const here = long([...between(1, 254), ...between(701, NEWEST)], {
      gaps: [{ after: 254, before: 701 }],
      target: target({ event: 5, state: "here" }),
    });
    view.update(here);
    expect(led().getAttribute("data-event-id")).toBe("5");
    expect(screen.queryByText("Loading the events this link leads to…")).toBeNull();
    // It went there once: a state that comes after it moves nothing.
    placed();
    timeline().scrollTop = 7;
    view.update(structuredClone(here));
    expect(timeline().scrollTop).toBe(7);
  });

  it("opens the episode of the event when it is folded, also of one that is loaded", () => {
    mountSession(newest());
    fireEvent.click(heading(2).querySelector("summary")!);
    expect(heading(2).open).toBe(false);
    fireEvent.click(risk(".env.720"));
    expect(heading(2).open).toBe(true);
    expect(led().getAttribute("data-event-id")).toBe("720");
    expect(led().closest("details[open]")).toBe(heading(2));
  });

  it("says plainly that the event is gone, or why the host gave nothing, and tries again", () => {
    const view = mountSession(newest());
    const gone = newest();
    gone.selected!.target = target({ state: "gone" });
    view.update(gone);
    expect(
      screen.getByText("This link leads to an event that this session no longer has."),
    ).toBeTruthy();
    const note = document.querySelector<HTMLElement>("[data-link=gone]")!;
    fireEvent.click(within(note).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/no longer has/)).toBeNull();

    const failed = newest();
    failed.selected!.target = target({
      id: 2,
      state: "failed",
      reason: "The LEMON host did not answer.",
    });
    view.update(failed);
    expect(
      screen.getByText(
        "The events this link leads to were not loaded. The LEMON host did not answer.",
      ),
    ).toBeTruthy();
    view.posted.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(view.posted).toContainEqual({
      type: "showEvent",
      host: "local",
      session: 1,
      target: { event: 5 },
    });
  });

  it("closes the drawer of a narrow window, which would cover the row", () => {
    mountSession(newest());
    fireEvent.click(screen.getAllByRole("button", { name: "Context" })[0]!);
    expect(document.querySelector(".session-context-open")).toBeTruthy();
    fireEvent.click(risk(".env.720"));
    expect(document.querySelector(".session-context-open")).toBeNull();
  });

  it("of a request that waits shows the card of that request, not the one on screen", () => {
    const state = newest();
    const [asked] = windowFixture().selected!.approvals;
    const request = (id: string, requested: number, command: string) => ({
      ...asked!,
      id,
      requested,
      title: { code: "none", args: {}, text: `Run ${command}` },
      detail: { ...asked!.detail, command },
    });
    state.selected!.approvals = [request("a-1", 1, "one"), request("a-2", 2, "two")];
    state.selected!.risk = [{ ...state.selected!.risk[0]!, event: null, approval: "a-2" }];
    mountSession(state);
    expect(document.querySelector(".ap-card")!.textContent).toContain("asks to run one");
    fireEvent.click(document.querySelector(".session-risk-region .rk-link")!);
    expect(document.querySelector(".ap-card")!.textContent).toContain("asks to run two");
  });

  it("of a request that ended leads to the row that tells of it", () => {
    const state = newest();
    state.selected!.approvals = [
      { ...windowFixture().selected!.approvals[0]!, id: "a-1", state: "approved" },
    ];
    state.selected!.risk = [{ ...state.selected!.risk[0]!, event: null, approval: "a-1" }];
    const view = mountSession(state);
    fireEvent.click(risk(".env.5"));
    expect(view.posted).toContainEqual({
      type: "showEvent",
      host: "local",
      session: 1,
      target: { request: "a-1" },
    });
  });
});

describe("the way to a row", () => {
  it("moves the timeline alone, not the page around it", () => {
    placed();
    const state = long(between(1, 300));
    state.selected!.target = target({ event: 60, want: { event: 60 }, state: "here" });
    mountSession(state);
    expect(led().getAttribute("data-event-id")).toBe("60");
    expect(seen).toEqual([]);
    // Its middle is where the middle of the timeline is.
    expect(timeline().scrollTop).toBe(80);
  });
});

describe("an event without a row of its own", () => {
  it("that opened its episode leads to the heading", () => {
    const view = mountSession(long(between(1, 300)));
    const next = long(between(1, 300));
    next.selected!.target = target({ want: { episode: 15 }, event: 100, state: "here" });
    view.update(next);
    expect(led()).toBe(heading(1));
  });

  it("whose request stands for it leads to the request's row (section 4.12)", () => {
    const state = long(between(1, 300));
    const { events } = state.selected!;
    Object.assign(events[59]!, {
      call: "c-1",
      summaryCode: { code: "summary.command.notRun", args: { command: "touch x" }, text: "" },
      detail: {
        kind: "command",
        command: "touch x",
        exitCode: null,
        failed: false,
        check: false,
        output: "",
        durationMs: null,
        declined: false,
      },
    });
    Object.assign(events[60]!, {
      call: "c-1",
      detail: { kind: "approval", approval: "a-1", phase: "requested", decision: null },
    });
    state.selected!.target = target({ want: { event: 60 }, event: 60, state: "here" });
    mountSession(state);
    expect(led().getAttribute("data-event-id")).toBe("61");
    expect(screen.getByRole("button", { name: "Show all events" })).toBeTruthy();
  });

  it("that the steps leave out is shown among all events", () => {
    const state = long(between(1, 300));
    const silent: Step = {
      ...windowFixture().selected!.steps[0]!,
      id: 90,
      episode: 14,
      at: state.selected!.events[59]!.at,
      kind: "done",
      text: "Done.",
      textCode: null,
      provenance: "claim",
      items: [],
      events: [60],
      supersedes: null,
    };
    state.selected!.steps = [silent];
    const view = mountSession(state);
    expect(timeline().querySelector('[data-event-id="60"]')).toBeNull();
    const next = structuredClone(state);
    next.selected!.target = target({ want: { event: 60 }, event: 60, state: "here" });
    view.update(next);
    expect(led().getAttribute("data-event-id")).toBe("60");
    expect(screen.getByRole("button", { name: "Show steps" })).toBeTruthy();
  });
});

describe("what is not loaded (section 6.4)", () => {
  const gapped = (over = {}) =>
    long([...between(1, 254), ...between(705, NEWEST)], {
      gaps: [{ after: 254, before: 705, ...over }],
    });
  const gaps = () => Array.from(document.querySelectorAll<HTMLElement>("[data-gap]"));

  it("between two pages is a row that says so and loads it", () => {
    const view = mountSession(gapped());
    const [gap] = gaps() as [HTMLElement];
    expect(gap.textContent).toMatch(/^The events between .+ and .+ are not loaded\./);
    // After the last row before it, above the next heading.
    const rows = Array.from(
      timeline().querySelectorAll("[data-event-id], [data-gap], summary"),
      (row) => row.getAttribute("data-gap") ?? row.getAttribute("data-event-id") ?? row.textContent,
    );
    const at = rows.indexOf("254-705");
    expect(rows[at - 1]).toBe("254");
    expect(rows[at + 1]).toMatch(/^Your prompt at/);
    fireEvent.click(within(gap).getByRole("button", { name: "Load them" }));
    expect(view.posted).toContainEqual({
      type: "loadGap",
      host: "local",
      session: 1,
      after: 254,
      before: 705,
    });
  });

  it("says while it loads that it does, and why it did not", () => {
    const view = mountSession(gapped({ state: "loading" }));
    expect(gaps()[0]!.textContent).toContain("Loading…");
    expect(within(gaps()[0]!).queryByRole("button")).toBeNull();
    view.update(gapped({ state: "failed", reason: "The LEMON host did not answer." }));
    expect(gaps()[0]!.textContent).toContain("The LEMON host did not answer.");
    expect(within(gaps()[0]!).getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("stands among all events where they are missing", () => {
    mountSession(gapped());
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    const rows = Array.from(
      timeline().querySelectorAll("[data-event-id], [data-gap]"),
      (row) => row.getAttribute("data-gap") ?? row.getAttribute("data-event-id"),
    );
    expect(rows.slice(253, 256)).toEqual(["254", "254-705", "705"]);
  });

  it("inside one episode stands between its rows", () => {
    const state = long([...between(700, 720), ...between(900, NEWEST)], {
      gaps: [{ after: 720, before: 900 }],
    });
    mountSession(state);
    const rows = Array.from(
      heading(2).querySelectorAll("[data-event-id], [data-gap]"),
      (row) => row.getAttribute("data-gap") ?? row.getAttribute("data-event-id"),
    );
    const at = rows.indexOf("720-900");
    expect(rows.slice(at - 1, at + 2)).toEqual(["720", "720-900", "900"]);
  });

  it("of an episode is said under its heading, all of it or its first events", () => {
    const view = mountSession(long(between(705, NEWEST)));
    const [first, second, third] = [0, 1, 2].map((at) => heading(at).textContent!);
    expect(first).toContain("The events of this episode are not loaded.");
    expect(second).toContain("The events of this episode are not loaded.");
    expect(third).toContain("The first events of this episode are not loaded.");
    fireEvent.click(within(heading(1)).getByRole("button", { name: "Load them" }));
    expect(view.posted).toContainEqual({
      type: "showEvent",
      host: "local",
      session: 1,
      target: { episode: 15 },
    });
  });

  it("is nothing where every event is here", () => {
    mountSession(long(between(1, 300)));
    expect(timeline().textContent).not.toContain("not loaded");
  });
});

describe("the request a notification named", () => {
  it("leads to its row in the timeline when it is over", () => {
    const state = newest();
    state.selected!.approvals = [
      { ...windowFixture().selected!.approvals[0]!, id: "a-1", state: "denied" },
    ];
    const view = mountSession(state);
    view.signal({ type: "focus", target: { request: "a-1" } });
    expect(view.posted).toContainEqual({
      type: "showEvent",
      host: "local",
      session: 1,
      target: { request: "a-1" },
    });
  });
});
