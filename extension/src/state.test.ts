import { describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { decision, episode, event, session as sessionOf } from "../test/fixtures";
import { MAX_EVENTS, WorkspaceState, type StateChange } from "./state";

const folder = { name: "w", path: "/w", uri: vscode.Uri.file("/w") };

describe("WorkspaceState", () => {
  it("merges since results by seq and tells what changed", () => {
    const state = new WorkspaceState(folder);
    const changes: StateChange[] = [];
    state.onDidChange((c) => changes.push(c));
    state.apply({
      events: [event({ seq: 1 })],
      sessions: [sessionOf({ id: 1, seq: 1 })],
      episodes: [episode({ id: 1, seq: 1 })],
      decisions: [],
      last: 1,
    });
    state.apply({
      events: [event({ seq: 2 })],
      sessions: [sessionOf({ id: 1, seq: 2, state: "idle" })],
      episodes: [episode({ id: 1, seq: 2, state: "done" })],
      decisions: [decision({ id: 5, seq: 2 })],
      last: 2,
    });
    expect(state.episodes.get(1)?.state).toBe("done");
    expect(state.sessions.get(1)?.state).toBe("idle");
    expect(state.decisions.get(5)?.key).toBe("retry limit");
    expect(state.after).toBe(2);
    expect(changes).toHaveLength(2);
    expect(changes[1]).toMatchObject({ sessions: [1], episodes: [1], decisions: [5] });
  });

  it("ignores an older record and repeated events, and fires nothing", () => {
    const state = new WorkspaceState(folder);
    state.apply({
      events: [event({ seq: 4 })],
      sessions: [],
      episodes: [episode({ id: 1, seq: 4 })],
      decisions: [],
      last: 4,
    });
    let fired = 0;
    state.onDidChange(() => (fired += 1));
    const changed = state.apply({
      events: [event({ seq: 4 })],
      sessions: [],
      episodes: [episode({ id: 1, seq: 3, state: "interrupted" })],
      decisions: [],
      last: 4,
    });
    expect(changed).toBe(false);
    expect(fired).toBe(0);
    expect(state.episodes.get(1)?.state).toBe("running");
    expect(state.events).toHaveLength(1);
  });

  it("keeps the last 2000 events", () => {
    const state = new WorkspaceState(folder);
    const events = Array.from({ length: MAX_EVENTS + 50 }, (_, i) => event({ seq: i + 1 }));
    state.apply({ events, sessions: [], episodes: [], decisions: [], last: events.length });
    expect(state.events).toHaveLength(MAX_EVENTS);
    expect(state.events[0]?.seq).toBe(51);
    expect(state.events[MAX_EVENTS - 1]?.seq).toBe(MAX_EVENTS + 50);
  });

  it("replaces a held event when one with the same id arrives with a newer seq", () => {
    const state = new WorkspaceState(folder);
    state.apply({
      events: [event({ seq: 3, summary: "Ran npm test" }), event({ seq: 5 })],
      sessions: [],
      episodes: [],
      decisions: [],
      last: 5,
    });
    const changes: StateChange[] = [];
    state.onDidChange((c) => changes.push(c));
    // Section 3.3 filled a field of event 3: it comes again with the seq of that change.
    const filled = event({ id: 3, seq: 8, summary: "Ran npm test · exit 0" });
    expect(
      state.apply({ events: [filled], sessions: [], episodes: [], decisions: [], last: 8 }),
    ).toBe(true);
    expect(state.events.map((e) => [e.id, e.seq])).toEqual([
      [5, 5],
      [3, 8],
    ]);
    expect(state.events[1]?.summary).toBe("Ran npm test · exit 0");
    expect(changes[0]?.events).toEqual([filled]);
    // The same change again, or an older one, changes nothing.
    expect(
      state.apply({
        events: [filled, event({ id: 3, seq: 6 })],
        sessions: [],
        episodes: [],
        decisions: [],
        last: 8,
      }),
    ).toBe(false);
    expect(state.events).toHaveLength(2);
  });

  it("keeps the sessions by seq and tells where an event came from", () => {
    const state = new WorkspaceState(folder);
    const session = (over: Parameters<typeof sessionOf>[0]) =>
      sessionOf({ id: 3, origin: "driven", seq: 5, ...over });
    expect(
      state.apply({ events: [], episodes: [], decisions: [], sessions: [session({})], last: 5 }),
    ).toBe(true);
    expect(state.originOf(3)).toBe("driven");
    expect(state.originOf(4)).toBeUndefined();
    // An older or the same session record changes nothing.
    expect(
      state.apply({
        events: [],
        episodes: [],
        decisions: [],
        sessions: [session({ origin: "hook", seq: 5 }), session({ origin: "hook", seq: 4 })],
        last: 5,
      }),
    ).toBe(false);
    expect(state.originOf(3)).toBe("driven");
    state.apply({
      events: [],
      episodes: [],
      decisions: [],
      sessions: [session({ origin: "hook", seq: 6 })],
      last: 6,
    });
    expect(state.originOf(3)).toBe("hook");
    state.load([], [], []);
    expect(state.originOf(3)).toBeUndefined();
    state.load([session({ origin: "import" })], [episode({ id: 9 })], [decision({ id: 2 })]);
    expect(state.originOf(3)).toBe("import");
    expect([...state.episodes.keys(), ...state.decisions.keys()]).toEqual([9, 2]);
  });

  it("applies a record only above the seq held for it, so a page twice adds nothing", () => {
    const state = new WorkspaceState(folder);
    const page = {
      events: [event({ seq: 7 })],
      sessions: [sessionOf({ id: 2, seq: 7 })],
      episodes: [episode({ id: 2, seq: 7 })],
      decisions: [decision({ id: 4, seq: 7 })],
      last: 7,
    };
    expect(state.apply(page)).toBe(true);
    let fired = 0;
    state.onDidChange(() => (fired += 1));
    expect(state.apply(page)).toBe(false);
    expect(fired).toBe(0);
    expect(state.after).toBe(7);
  });
});
