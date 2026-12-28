import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRequest, Project } from "../../shared/app.ts";
import type { Plan } from "../../shared/plan.ts";
import { setLanguage } from "../../ui/l10n/index.ts";
import { NOTHING, Notices, type Notice } from "./notices.ts";

const request = (id: string, more: Partial<AppRequest> = {}) =>
  ({
    id,
    project: "p",
    agent: "codex",
    state: "open",
    where: "both",
    title: { code: "test.unknown", args: {}, text: `Run  npm\ntest ${id}` },
    ...more,
  }) as AppRequest;

function rig() {
  const told: Notice[] = [];
  /** The places in `told` of those that were taken back. */
  const back: number[] = [];
  const now = { focused: false, requests: true, finished: true };
  const known = new Map<string, AppRequest>();
  const notices = new Notices({
    tell(notice) {
      const at = told.push(notice) - 1;
      return () => void back.push(at);
    },
    focused: () => now.focused,
    settings: () => now,
    project: (id) => ({ id, name: `name of ${id}` }) as Project,
    request: (id) => known.get(id),
  });
  const ask = (...requests: AppRequest[]) => {
    for (const one of requests) known.set(one.id, one);
    notices.asked(requests);
  };
  /** The host tells that a request is another now, or gone. */
  const turn = (id: string, request?: AppRequest) => {
    if (request) known.set(id, request);
    else known.delete(id);
    notices.settle();
  };
  return { notices, told, back, now, known, ask, turn };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  setLanguage("en");
});

describe("the notification of a request", () => {
  it("has the project, the agent and the request, and is there once", () => {
    const { ask, told } = rig();
    ask(request("a"));
    vi.advanceTimersByTime(2_000);
    expect(told).toEqual([
      {
        title: "name of p",
        body: "Codex asks: Run npm test a",
        about: { project: "p", call: null, requests: ["a"] },
      },
    ]);
    vi.advanceTimersByTime(60_000);
    expect(told).toHaveLength(1);
  });

  it("is one with the number for several within 2 s", () => {
    const { ask, told } = rig();
    ask(request("a"));
    vi.advanceTimersByTime(1_500);
    ask(request("b", { project: "q" }), request("c"));
    vi.advanceTimersByTime(500);
    expect(told).toEqual([
      {
        title: "LEMON",
        body: "3 waiting requests",
        about: { project: "p", call: null, requests: ["a", "b", "c"] },
      },
    ]);
    ask(request("d"));
    vi.advanceTimersByTime(2_000);
    expect(told).toHaveLength(2);
  });

  it("is in the person's language", () => {
    const { ask, told } = rig();
    setLanguage("ko");
    ask(request("a"), request("b"));
    vi.advanceTimersByTime(2_000);
    expect(told[0]?.body).toBe("요청 2개가 기다리고 있습니다");
  });

  it("is not there when the person sees the window, turned it off, or nothing waits any more", () => {
    const { ask, told, now, known } = rig();
    now.focused = true;
    ask(request("a"));
    now.focused = false;
    vi.advanceTimersByTime(5_000);
    ask(request("b"));
    now.focused = true;
    vi.advanceTimersByTime(5_000);
    now.focused = false;
    now.requests = false;
    ask(request("c"));
    vi.advanceTimersByTime(5_000);
    now.requests = true;
    ask(request("d"), request("e"));
    known.set("d", request("d", { state: "ended" }));
    known.set("e", request("e", { where: "terminal" }));
    vi.advanceTimersByTime(5_000);
    expect(told).toEqual([]);
  });

  it("goes when none of its requests waits any more", () => {
    const { ask, back, turn } = rig();
    ask(request("a"));
    vi.advanceTimersByTime(2_000);
    ask(request("b"), request("c"));
    vi.advanceTimersByTime(2_000);
    turn("b", request("b", { state: "ended" }));
    expect(back).toEqual([]);
    turn("a");
    expect(back).toEqual([0]);
    turn("c", request("c", { where: "terminal" }));
    turn("d");
    expect(back).toEqual([0, 1]);
  });

  it("does not show a text without end", () => {
    const { ask, told } = rig();
    ask(request("a", { title: { code: "x", args: {}, text: "한".repeat(5_000) } }));
    vi.advanceTimersByTime(2_000);
    expect(told[0]?.body.length).toBeLessThan(200);
  });
});

describe("the notification of a finished plan", () => {
  const plan = { id: "1", title: "Limits per category" } as Plan;

  it("names the plan and the project, and stays", () => {
    const { notices, told, back } = rig();
    notices.finished("p", plan);
    notices.settle();
    expect(told).toEqual([
      {
        title: "name of p",
        body: "The plan is finished: Limits per category",
        about: { ...NOTHING, project: "p" },
      },
    ]);
    expect(back).toEqual([]);
  });

  it("has a setting of its own", () => {
    const { notices, told, now } = rig();
    now.finished = false;
    notices.finished("p", plan);
    now.finished = true;
    now.focused = true;
    notices.finished("p", plan);
    expect(told).toEqual([]);
  });
});
