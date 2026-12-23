// The texts of the composer that no host has taken (docs/extension.md section 6.5): what the store
// keeps, gives back and sends again, also across a reload of the window.
import { describe, expect, it } from "vitest";
import { OUTBOX_KEY, Outbox, type Carrier } from "./outbox";

function store() {
  const values = new Map<string, unknown>();
  return {
    values,
    get: <T>(key: string) => values.get(key) as T | undefined,
    // A memento keeps JSON, not objects.
    update: async (key: string, value: unknown) =>
      void values.set(key, JSON.parse(JSON.stringify(value))),
  };
}

const send = (text: string, session = 7): Carrier => ({
  type: "send",
  host: "local",
  session,
  text,
});
const start: Carrier = {
  type: "start",
  host: "local",
  workspace: "w1",
  tool: "codex",
  mode: "direct",
  prompt: "Add a test",
  tools: { edit: "allow", bash: "ask", web: "ask" },
};
const states = (outbox: Outbox) =>
  (outbox.view().outbox ?? []).map(({ id, state, reason, text }) => ({ id, state, reason, text }));

describe("the outbox", () => {
  it("holds a text until its host accepted it, and names it accepted then", () => {
    const outbox = new Outbox(store(), "reloaded");
    expect(outbox.view()).toEqual({});
    outbox.hold(start, "r1", "w1", 5);
    expect(outbox.view().outbox).toEqual([
      {
        id: "r1",
        host: "local",
        session: null,
        text: "Add a test",
        at: 5,
        state: "sending",
        reason: null,
      },
    ]);
    outbox.accept("r1");
    expect(outbox.view()).toEqual({ outbox: [], accepted: ["r1"] });
  });

  it("gives a refused text back with its reason, once", () => {
    const outbox = new Outbox(store(), "reloaded");
    outbox.hold(send("Go on"), "r1", "w1", 5);
    outbox.giveBack("r1", "No.");
    expect(states(outbox)).toEqual([{ id: "r1", state: "returned", reason: "No.", text: "Go on" }]);
    outbox.forget("r1");
    expect(states(outbox)).toEqual([]);
    outbox.forget("r1");
    outbox.giveBack("r1", "again");
    expect(states(outbox)).toEqual([]);
  });

  it("forgets only a returned text: one that waits or is being sent stays", () => {
    const outbox = new Outbox(store(), "reloaded");
    outbox.hold(send("one"), "r1", "w1", 1);
    outbox.hold(send("two"), "r2", "w1", 2);
    outbox.wait("r2");
    outbox.forget("r1");
    outbox.forget("r2");
    expect(states(outbox).map((item) => item.id)).toEqual(["r1", "r2"]);
  });

  it("keeps one queue for each session, oldest first", () => {
    const outbox = new Outbox(store(), "reloaded");
    for (const [id, session] of [
      ["a", 7],
      ["b", 8],
      ["c", 7],
    ] as const) {
      outbox.hold(send(id, session), id, "w1", 1);
      outbox.wait(id);
    }
    expect(outbox.waiting().map((queue) => queue.map((item) => item.id))).toEqual([
      ["a", "c"],
      ["b"],
    ]);
  });

  it("after a reload every waiting message still waits, and a cut-off send comes back", () => {
    const kept = store();
    const before = new Outbox(kept, "reloaded");
    before.hold(send("first"), "w1", "w", 1);
    before.wait("w1");
    before.hold(send("second"), "w2", "w", 2);
    before.wait("w2");
    before.sending("w2", "change-2");
    before.hold(start, "s1", "w", 3);
    before.hold(send("over the link", 9), "l1", "w", 4);
    before.replay("l1", "key-1", "dropped");

    const after = new Outbox(kept, "reloaded");
    expect(states(after)).toEqual([
      { id: "w1", state: "waiting", reason: null, text: "first" },
      { id: "w2", state: "waiting", reason: null, text: "second" },
      { id: "s1", state: "returned", reason: "reloaded", text: "Add a test" },
      { id: "l1", state: "sending", reason: "dropped", text: "over the link" },
    ]);
    // The host may have taken the first try: the next one carries the same change ID.
    expect(after.get("w2")?.change).toBe("change-2");
    expect(after.replayed().map((item) => item.replay)).toEqual(["key-1"]);
  });

  it("names the session of a Start its host took, also after a reload", () => {
    const kept = store();
    const outbox = new Outbox(kept, "reloaded");
    outbox.hold(start, "r1", "w1", 5);
    expect(outbox.starting()).toBe(true);
    outbox.accept("r1", { host: "local", session: 9 });
    expect(outbox.starting()).toBe(false);
    const view = {
      outbox: [],
      accepted: ["r1"],
      started: [{ id: "r1", host: "local", session: 9 }],
    };
    expect(outbox.view()).toEqual(view);
    // The carrier of the text accepts it as well, once the session shows.
    outbox.accept("r1");
    expect(outbox.view()).toEqual(view);
    expect(new Outbox(kept, "reloaded").view()).toEqual(view);
  });

  it("knows the Starts the person left for another choice", () => {
    const kept = store();
    const outbox = new Outbox(kept, "reloaded");
    outbox.hold(start, "r1", "w1", 5);
    outbox.hold(send("Go on"), "r2", "w1", 6);
    outbox.leaveStarts();
    outbox.hold(start, "r3", "w1", 7);
    expect(["r1", "r2", "r3"].map((id) => outbox.get(id)?.left)).toEqual([
      true,
      undefined,
      undefined,
    ]);
    expect(outbox.starting()).toBe(true);
    // One the dropped link sends again later holds nothing up, and it is still left after a reload.
    outbox.replay("r1", "key-1", "dropped");
    outbox.replay("r3", "key-3", "dropped");
    expect(outbox.starting()).toBe(false);
    const after = new Outbox(kept, "reloaded");
    expect(after.replayed().map((item) => [item.id, item.left])).toEqual([
      ["r1", true],
      ["r3", undefined],
    ]);
  });

  it("ignores what is not an outbox in the stored state", () => {
    for (const bad of [
      null,
      3,
      "x",
      [],
      { items: 3 },
      { items: [null, { id: 1 }], accepted: [4], started: [null, { id: "r1" }] },
    ]) {
      const kept = store();
      kept.values.set(OUTBOX_KEY, bad);
      expect(new Outbox(kept, "reloaded").view()).toEqual({});
    }
  });
});
