// M1 to M8 of docs/remote.md section 8, and the rules behind them. The reducer is driven by a rig
// that plays the part of the child (it records what would be spawned, written and killed) and of
// the clock (timers are virtual and only move when a test advances them).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type * as LS from "./link-state.cts";
import type { BridgeReply, Destination, UncertainWrite } from "./shapes.cts";
import { loadCts, unloadCts } from "./testing/load.ts";

let L: typeof LS;
beforeAll(async () => {
  L = await loadCts<typeof LS>("link-state");
});
afterAll(unloadCts);

const KEY = "ab".repeat(32);
const FP = "ABAB-ABAB-ABAB-ABAB";
const METHODS = [
  "hello",
  "host.status",
  "project.edit",
  "project.list",
  "run.assign",
  "run.events",
  "run.list",
  "run.retry",
  "run.start",
  "shutdown",
];

type Ev = LS.LinkEvent extends infer E ? (E extends unknown ? Omit<E, "at"> : never) : never;
type Sent = { gen: number; line: string };

class Rig {
  state: LS.LinkState;
  now = 1_000_000;
  timers = new Map<string, number>();
  spawned: number[] = [];
  written: Sent[] = [];
  ended: number[] = [];
  killed: number[] = [];
  replies = new Map<number, BridgeReply>();
  sends: Array<Extract<LS.Effect, { type: "send" }>> = [];
  saves = 0;
  serves = 0;
  removals = 0;
  all: LS.Effect[] = [];
  private calls = 0;

  constructor(config: Partial<LS.LinkConfig> = {}) {
    this.state = L.initial({
      ref: "local",
      label: "This computer",
      fingerprint: FP,
      pinned: KEY,
      session: "t",
      autoConnect: true,
      uncertain: null,
      now: this.now,
      ...config,
    });
  }

  feed(event: Ev): LS.Effect[] {
    const result = L.step(this.state, { ...event, at: this.now } as LS.LinkEvent);
    this.state = result.state;
    for (const effect of result.effects) this.apply(effect);
    this.all.push(...result.effects);
    return result.effects;
  }
  private apply(effect: LS.Effect): void {
    switch (effect.type) {
      case "spawn":
        this.spawned.push(effect.gen);
        this.written.push({ gen: effect.gen, line: effect.hello });
        break;
      case "send":
        this.sends.push(effect);
        this.written.push({ gen: effect.gen, line: effect.line });
        break;
      case "endStdin":
        this.ended.push(effect.gen);
        break;
      case "kill":
        this.killed.push(effect.gen);
        break;
      case "timer":
        this.timers.set(effect.name, this.now + effect.ms);
        break;
      case "cancel":
        this.timers.delete(effect.name);
        break;
      case "reply":
        this.replies.set(effect.callId, effect.reply);
        break;
      case "save":
        this.saves += 1;
        break;
      case "startLocal":
        this.serves += 1;
        break;
      case "pairRemove":
        this.removals += 1;
        break;
    }
  }
  /** Move the clock and run the timers that fall due, earliest first. */
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      let next: [string, number] | null = null;
      for (const entry of this.timers)
        if (entry[1] <= end && (!next || entry[1] < next[1])) next = entry;
      if (!next) break;
      this.timers.delete(next[0]);
      this.now = Math.max(this.now, next[1]);
      this.feed({ type: "timer", name: next[0] });
    }
    this.now = end;
  }

  get gen(): number {
    return this.state.gen;
  }
  get lastLine(): string {
    return this.written[this.written.length - 1]?.line ?? "";
  }
  /** Answer the pending hello of the current child. */
  hello(result: Record<string, unknown> = {}): LS.Effect[] {
    const id = this.state.helloId;
    const body = {
      protocol: 1,
      host: KEY,
      remote: false,
      os: "linux",
      version: "1",
      time: this.now,
      started: 5,
      methods: METHODS,
      ...result,
    };
    return this.feed({
      type: "line",
      gen: this.gen,
      text: JSON.stringify({ jsonrpc: "2.0", id, result: body }),
    });
  }
  helloText(text: string): void {
    this.feed({ type: "line", gen: this.gen, text });
  }
  exit(code: number | null, stderr = ""): void {
    this.feed({ type: "exit", gen: this.gen, code, stderr });
  }
  connect(): this {
    this.feed({ type: "connect" });
    return this;
  }
  connected(): this {
    this.connect();
    this.hello();
    return this;
  }
  call(
    method: string,
    params: Record<string, unknown> = {},
    extra: Partial<{ confirm: Destination | null; previous: Destination | null }> = {},
  ): number {
    const callId = ++this.calls;
    this.feed({ type: "call", callId, method, params, confirm: null, previous: null, ...extra });
    return callId;
  }
  /** Answer the call that is in flight. */
  answer(result: unknown = {}): void {
    const id = this.state.inflight?.id;
    this.feed({
      type: "line",
      gen: this.gen,
      text: JSON.stringify({ jsonrpc: "2.0", id, result }),
    });
  }
  fail(kind: string, message = "No."): void {
    const id = this.state.inflight?.id;
    this.feed({
      type: "line",
      gen: this.gen,
      text: JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message, data: { kind } },
      }),
    });
  }
  reply(callId: number): BridgeReply | undefined {
    return this.replies.get(callId);
  }
  /** The error of a reply, or a failure of the test. */
  error(callId: number) {
    const reply = this.replies.get(callId);
    if (!reply || reply.ok) throw new Error("expected a refusal, got " + JSON.stringify(reply));
    return reply.error;
  }
}

const edit = (change: string) => ({ project: "p-1", base: 3, change, edit: { op: "fold" } });

describe("transitions follow the table", () => {
  // M1. One case for each row of the state table in docs/remote.md section 4.
  it("idle + connect: connecting, spawn, hello written at once, 60 s timer, autoConnect on", () => {
    const rig = new Rig({ autoConnect: false });
    const effects = rig.feed({ type: "connect" });
    expect(rig.state).toMatchObject({
      state: "connecting",
      reason: null,
      autoConnect: true,
      gen: 1,
    });
    const spawn = effects.find((e) => e.type === "spawn");
    expect(spawn).toMatchObject({ type: "spawn", gen: 1 });
    expect(JSON.parse((spawn as { hello: string }).hello)).toEqual({
      jsonrpc: "2.0",
      protocol: 1,
      id: "t-1",
      method: "hello",
      params: {},
    });
    expect(effects.findIndex((e) => e.type === "spawn")).toBeLessThan(
      effects.findIndex((e) => e.type === "timer"),
    );
    expect(rig.timers.get("hello")).toBe(rig.now + 60_000);
    expect(rig.saves).toBe(1);
  });

  it("connecting + hello OK: connected, backoff reset, methods and offset kept", () => {
    const rig = new Rig().connect();
    rig.exit(2);
    rig.advance(500);
    rig.exit(2);
    expect(rig.state.backoff).toBe(2);
    rig.advance(1000);
    rig.now += 100;
    rig.hello({ time: rig.state.helloSentAt + 50 + 3_600_000, methods: ["hello", "run.list"] });
    expect(rig.state).toMatchObject({
      state: "connected",
      reason: null,
      backoff: 0,
      protocol: 1,
      methods: ["hello", "run.list"],
      os: "linux",
    });
    expect(rig.state.clockOffsetMs).toBe(3_600_000);
    expect(rig.timers.has("hello")).toBe(false);
    rig.exit(6);
    expect(rig.timers.get("respawn")).toBe(rig.now + 500);
    expect(L.view(rig.state).methods).toEqual(["hello", "run.list"]);
  });

  it("lost + hello OK: connected; the uncertain write goes first and then the queue", () => {
    const rig = new Rig().connected();
    const id = rig.call("project.edit", edit("c-1"));
    rig.exit(6);
    expect(rig.state.state).toBe("lost");
    expect(rig.error(id).data?.uncertain).toEqual({ method: "project.edit", key: "c-1" });
    rig.advance(500);
    rig.hello();
    expect(rig.state.state).toBe("connected");
    expect(rig.sends.length).toBe(2);
    const original = rig.sends[0];
    const repeat = rig.sends[1];
    expect(repeat?.line).toBe(original?.line);
    expect(repeat?.callId).toBeNull();
    expect(rig.state.inflight?.kind).toBe("repeat");
    const queued = rig.call("project.list");
    expect(rig.sends.length).toBe(2);
    expect(rig.state.queue.length).toBe(1);
    rig.answer({ revision: 4 });
    expect(rig.sends.length).toBe(3);
    expect(queued).toBe(2);
  });

  it.each([
    [2, "waiting"],
    [4, "address"],
    [5, "starting"],
    [6, "dropped"],
  ] as const)(
    "connecting + exit %i: connecting with reason %s, respawn after the backoff",
    (code, reason) => {
      const rig = new Rig().connect();
      rig.exit(code, "stopped");
      expect(rig.state).toMatchObject({ state: "connecting", reason, alive: false });
      expect(rig.timers.get("respawn")).toBe(rig.now + 500);
      expect(rig.timers.has("hello")).toBe(false);
      expect(L.view(rig.state).detail).toContain("stopped");
      rig.advance(499);
      expect(rig.spawned).toEqual([1]);
      rig.advance(1);
      expect(rig.spawned).toEqual([1, 2]);
      expect(rig.state.state).toBe("connecting");
    },
  );

  it("the backoff is 0.5, 1, 2, 4 and then 5 seconds", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 40].map(L.backoffMs)).toEqual([
      500, 1000, 2000, 4000, 5000, 5000, 5000, 5000,
    ]);
    const rig = new Rig().connect();
    const waits: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      rig.exit(2);
      const due = rig.timers.get("respawn") ?? 0;
      waits.push(due - rig.now);
      rig.advance(due - rig.now);
    }
    expect(waits).toEqual([500, 1000, 2000, 4000, 5000, 5000, 5000]);
  });

  it("connecting + exit 5 on the local host starts serve at most every 10 seconds", () => {
    const rig = new Rig().connect();
    rig.exit(5);
    expect(rig.serves).toBe(1);
    rig.advance(500);
    rig.exit(5);
    expect(rig.serves).toBe(1);
    rig.advance(9_000);
    rig.advance(1_000);
    rig.advance(5_000);
    rig.exit(5);
    expect(rig.serves).toBe(2);
    const remote = new Rig({ ref: "h-0123456789abcdef" }).connect();
    remote.exit(5);
    expect(remote.serves).toBe(0);
  });

  it("connecting + the 60 s first-hello timer: connecting with reason timeout, child killed, respawn", () => {
    const rig = new Rig().connect();
    rig.advance(59_999);
    expect(rig.killed).toEqual([]);
    rig.advance(1);
    expect(rig.killed).toEqual([1]);
    expect(rig.state).toMatchObject({ state: "connecting", reason: "timeout", alive: false });
    rig.advance(500);
    expect(rig.spawned).toEqual([1, 2]);
    rig.exit(2);
    expect(rig.state.reason).toBe("waiting");
  });

  it.each([0, 2, 4, 5, 6, null])(
    "connected + exit %s: lost, queued and in-flight calls rejected with away",
    (code) => {
      const rig = new Rig().connected();
      const first = rig.call("project.list");
      const second = rig.call("project.list");
      rig.exit(code);
      expect(rig.state.state).toBe("lost");
      for (const id of [first, second]) {
        const error = rig.error(id);
        expect(error.kind).toBe("away");
        expect(error.data).toEqual({ host: "local", state: "lost" });
      }
      expect(rig.state.inflight).toBeNull();
      expect(rig.state.queue).toEqual([]);
      expect(rig.timers.get("respawn")).toBe(rig.now + 500);
      expect(rig.timers.has("call")).toBe(false);
    },
  );

  it("connected + a call past 35 s: lost, the child is killed, calls rejected, respawn", () => {
    const rig = new Rig().connected();
    const first = rig.call("project.list");
    const second = rig.call("project.list");
    rig.advance(34_999);
    expect(rig.state.state).toBe("connected");
    rig.advance(1);
    expect(rig.state).toMatchObject({ state: "lost", reason: "timeout" });
    expect(rig.killed).toEqual([1]);
    expect(rig.error(first).kind).toBe("away");
    expect(rig.error(second).kind).toBe("away");
    rig.advance(500);
    expect(rig.spawned).toEqual([1, 2]);
  });

  it.each([
    [2, "waiting"],
    [4, "address"],
    [5, "starting"],
    [6, "dropped"],
  ] as const)("lost + exit %i: lost with reason %s, respawn after the backoff", (code, reason) => {
    const rig = new Rig().connected();
    rig.exit(6);
    rig.advance(500);
    expect(rig.state.state).toBe("lost");
    rig.exit(code);
    expect(rig.state).toMatchObject({ state: "lost", reason });
    expect(rig.timers.get("respawn")).toBe(rig.now + 1000);
    rig.advance(1000);
    expect(rig.spawned).toEqual([1, 2, 3]);
    expect(rig.state.state).toBe("lost");
  });

  it("lost + the first-hello timer: killed and respawned", () => {
    const rig = new Rig().connected();
    rig.exit(6);
    rig.advance(500);
    rig.advance(60_000);
    expect(rig.killed).toEqual([2]);
    expect(rig.state).toMatchObject({ state: "lost", reason: "timeout" });
  });

  it.each([
    [3, "key"],
    [1, "setup"],
  ] as const)(
    "connecting, lost and (for 3) connected + exit %i: refused (%s), no respawn",
    (code, reason) => {
      for (const make of [
        () => new Rig().connect(),
        () => new Rig().connected(),
        () => {
          const rig = new Rig().connected();
          rig.exit(6);
          rig.advance(500);
          return rig;
        },
      ]) {
        const rig = make();
        // Exit 1 of a child that was connected is a loss: the test after the next one.
        if (code === 1 && rig.state.state === "connected") continue;
        const calls = rig.state.state === "connected" ? [rig.call("project.list")] : [];
        const spawns = rig.spawned.length;
        rig.exit(code);
        expect(rig.state).toMatchObject({ state: "refused", reason });
        expect(rig.timers.has("respawn")).toBe(false);
        rig.advance(600_000);
        expect(rig.spawned.length).toBe(spawns);
        for (const id of calls) expect(rig.error(id).kind).toBe("away");
      }
    },
  );

  it("connecting and lost + hello with another protocol, an error or another host: incompatible, child closed, no respawn", () => {
    const cases: Array<[string, (rig: Rig) => void, string]> = [
      ["protocol 2", (rig) => void rig.hello({ protocol: 2 }), "protocol"],
      [
        "an error",
        (rig) =>
          rig.helloText(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rig.state.helloId,
              error: { code: -32000, message: "No.", data: { kind: "unsupported" } },
            }),
          ),
        "protocol",
      ],
      ["a missing method list", (rig) => void rig.hello({ methods: "all" }), "protocol"],
      ["another host", (rig) => void rig.hello({ host: "cd".repeat(32) }), "identity"],
    ];
    for (const [, answer, reason] of cases) {
      for (const lost of [false, true]) {
        const rig = new Rig().connected();
        if (lost) {
          rig.exit(6);
          rig.advance(500);
        } else {
          rig.state = { ...rig.state, state: "connecting" };
          rig.exit(6);
          rig.advance(500);
        }
        const gen = rig.gen;
        answer(rig);
        expect(rig.state).toMatchObject({ state: "incompatible", reason, alive: false });
        expect(rig.ended).toContain(gen);
        expect(rig.timers.get("kill:" + gen)).toBe(rig.now + 1500);
        rig.advance(600_000);
        expect(rig.killed).toEqual([gen]);
        expect(rig.spawned.length).toBe(gen);
      }
    }
  });

  it.each(["connecting", "connected", "lost", "refused", "incompatible"] as const)(
    "%s + disconnect: idle, stdin closed, killed after 1.5 s, autoConnect off",
    (from) => {
      const rig = new Rig().connect();
      if (from === "connected") rig.hello();
      if (from === "lost") {
        rig.hello();
        rig.exit(6);
      }
      if (from === "refused") rig.exit(3);
      if (from === "incompatible") rig.hello({ protocol: 2 });
      const gen = rig.gen;
      const alive = rig.state.alive;
      rig.feed({ type: "disconnect" });
      expect(rig.state).toMatchObject({ state: "idle", reason: null, autoConnect: false });
      if (alive) {
        expect(rig.ended.at(-1)).toBe(gen);
        rig.advance(1499);
        expect(rig.killed).not.toContain(gen);
        rig.advance(1);
        expect(rig.killed).toContain(gen);
      }
      rig.advance(600_000);
      expect(rig.spawned.length).toBe(gen);
    },
  );

  it("idle + disconnect changes nothing but autoConnect", () => {
    const rig = new Rig();
    rig.feed({ type: "disconnect" });
    expect(rig.state).toMatchObject({ state: "idle", autoConnect: false });
    expect(rig.spawned).toEqual([]);
  });

  it.each(["refused", "incompatible"] as const)("%s + retry: connecting, spawn", (from) => {
    const rig = new Rig().connect();
    if (from === "refused") rig.exit(3);
    else rig.hello({ protocol: 2 });
    rig.advance(1500);
    rig.feed({ type: "retry" });
    expect(rig.state).toMatchObject({ state: "connecting", reason: null, alive: true });
    expect(rig.spawned.length).toBe(2);
    expect(rig.written.at(-1)?.line).toContain('"hello"');
    rig.hello();
    expect(rig.state.state).toBe("connected");
  });

  it("refused + Pair again succeeded: connecting, spawn. A connected host starts over", () => {
    const rig = new Rig().connect();
    rig.exit(3);
    rig.feed({ type: "paired" });
    expect(rig.state.state).toBe("connecting");
    expect(rig.spawned.length).toBe(2);
    rig.hello();
    const waiting = rig.call("project.list");
    const gen = rig.gen;
    rig.feed({ type: "paired" });
    expect(rig.state.state).toBe("connecting");
    expect(rig.ended).toContain(gen);
    expect(rig.error(waiting).kind).toBe("away");
    expect(rig.spawned.length).toBe(3);
  });

  it("retry does nothing outside refused and incompatible", () => {
    const rig = new Rig().connected();
    const before = rig.state;
    expect(rig.feed({ type: "retry" })).toEqual([]);
    expect(rig.state).toBe(before);
  });

  it.each(["idle", "connecting", "connected", "lost", "refused", "incompatible"] as const)(
    "%s + unpair: removed, child closed, pair remove, uncertain dropped as unknown",
    (from) => {
      const rig = new Rig({ ref: "h-0123456789abcdef" });
      if (from !== "idle") rig.connect();
      if (from === "connected" || from === "lost") rig.hello();
      if (from === "lost") rig.exit(6);
      if (from === "refused") rig.exit(3);
      if (from === "incompatible") rig.hello({ protocol: 2 });
      const uncertain: UncertainWrite = {
        id: "x-1",
        method: "project.edit",
        params: edit("c-9"),
        key: "c-9",
        sentAt: 5,
      };
      rig.state = { ...rig.state, uncertain };
      const gen = rig.gen;
      const alive = rig.state.alive;
      rig.feed({ type: "unpair" });
      expect(rig.state.phase).toBe("removed");
      expect(rig.removals).toBe(1);
      expect(rig.state.uncertain).toBeNull();
      expect(rig.state.reconciled).toMatchObject({
        outcome: "unknown",
        method: "project.edit",
        key: "c-9",
      });
      if (alive) expect(rig.ended).toContain(gen);
      rig.advance(600_000);
      expect(rig.spawned.length).toBe(gen);
      expect(L.view(rig.state).ref).toBe("h-0123456789abcdef");
    },
  );

  it("any + quit: children closed, autoConnect unchanged, calls rejected, nothing started", () => {
    for (const from of ["connecting", "connected", "lost", "refused"] as const) {
      const rig = new Rig().connect();
      if (from === "connected") rig.hello();
      if (from === "lost") {
        rig.hello();
        rig.exit(6);
      }
      if (from === "refused") rig.exit(3);
      const gen = rig.gen;
      const alive = rig.state.alive;
      const waiting = from === "connected" ? rig.call("project.list") : null;
      rig.feed({ type: "quit" });
      expect(rig.state).toMatchObject({ phase: "quit", autoConnect: true, alive: false });
      if (alive) expect(rig.ended).toContain(gen);
      if (waiting !== null) expect(rig.error(waiting).kind).toBe("away");
      rig.advance(600_000);
      expect(rig.spawned.length).toBe(gen);
      expect(rig.serves).toBe(0);
      expect(rig.removals).toBe(0);
    }
  });

  it("connected + exit 1: lost and respawned, because a killed child ends with 1 on Windows", () => {
    const rig = new Rig().connected();
    const id = rig.call("project.list", {});
    rig.exit(1);
    expect(rig.state).toMatchObject({ state: "lost", reason: "dropped", alive: false });
    expect(rig.error(id).kind).toBe("away");
    expect(rig.timers.get("respawn")).toBe(rig.now + 500);
    rig.advance(500);
    expect(rig.spawned).toEqual([1, 2]);
    // The new child has not answered hello: exit 1 with its sentence is a refusal again.
    rig.exit(1, "The profile is not valid.");
    expect(rig.state).toMatchObject({ state: "refused", reason: "setup" });
    rig.advance(600_000);
    expect(rig.spawned).toEqual([1, 2]);
  });

  it("an exit of an older child changes nothing", () => {
    const rig = new Rig().connect();
    rig.exit(6);
    rig.advance(500);
    const state = rig.state;
    rig.feed({ type: "exit", gen: 1, code: 3, stderr: "" });
    expect(rig.state).toEqual(state);
  });

  it("a damaged profile is refused (setup) and never spawned", () => {
    const rig = new Rig({ ref: "h-0123456789abcdef", pinned: null, damaged: true });
    expect(rig.state).toMatchObject({ state: "refused", reason: "setup" });
    rig.feed({ type: "connect" });
    rig.feed({ type: "retry" });
    expect(rig.spawned).toEqual([]);
    rig.feed({ type: "profile", pinned: KEY, damaged: false });
    rig.feed({ type: "retry" });
    expect(rig.spawned).toEqual([1]);
  });

  it("a reply with another ID is a broken link: lost, killed, calls rejected", () => {
    const rig = new Rig().connected();
    const waiting = rig.call("project.list");
    rig.feed({
      type: "line",
      gen: rig.gen,
      text: JSON.stringify({ jsonrpc: "2.0", id: "other", result: {} }),
    });
    expect(rig.state).toMatchObject({ state: "lost", reason: "dropped" });
    expect(rig.killed).toEqual([1]);
    expect(rig.error(waiting).kind).toBe("away");
  });

  it("the detail never holds a key, an address or a path", () => {
    const rig = new Rig().connect();
    rig.exit(2, "cannot bind 100.64.1.2:47100 for /home/ann/.local/share/LEMON/host key " + KEY);
    const detail = L.view(rig.state).detail;
    expect(detail).not.toMatch(/100\.64|\/home|ab{20}/);
    expect(detail).toContain("<address>");
    expect(detail).toContain("<path>");
    expect(detail).toContain("<key>");
  });
});

describe("away host rejects at once", () => {
  // M2.
  it.each([
    ["idle", "away"],
    ["connecting", "away"],
    ["lost", "away"],
    ["refused", "refused"],
    ["incompatible", "incompatible"],
  ] as const)("%s: %s within the same step, nothing written", (state, kind) => {
    const rig = new Rig();
    if (state !== "idle") rig.connect();
    if (state === "lost") {
      rig.hello();
      rig.exit(6);
    }
    if (state === "refused") rig.exit(3);
    if (state === "incompatible") rig.hello({ protocol: 2 });
    const writes = rig.written.length;
    const effects = rig.feed({
      type: "call",
      callId: 77,
      method: "project.list",
      params: {},
      confirm: null,
      previous: null,
    });
    expect(effects.map((e) => e.type)).toEqual(["reply"]);
    const error = rig.error(77);
    expect(error.kind).toBe(kind);
    expect(error.data).toEqual({ host: "local", state });
    expect(rig.written.length).toBe(writes);
    expect(rig.state.queue).toEqual([]);
  });
});

describe("uncertain write is repeated once, also after restart", () => {
  // M3.
  it("stores the write before it is sent, keeps it when the link drops, and repeats the same line first", () => {
    const rig = new Rig().connected();
    const id = rig.call("project.edit", edit("c-1"));
    const send = rig.sends[0];
    expect(send).toMatchObject({ durable: true, callId: id });
    expect(rig.state.uncertain).toMatchObject({
      method: "project.edit",
      key: "c-1",
      params: edit("c-1"),
    });
    expect(rig.state.uncertain?.id).toBe(JSON.parse(send?.line ?? "{}").id);
    rig.exit(6);
    expect(rig.error(id)).toMatchObject({
      kind: "away",
      data: { host: "local", state: "lost", uncertain: { method: "project.edit", key: "c-1" } },
    });
    expect(rig.state.uncertain?.key).toBe("c-1");
    expect(L.view(rig.state).uncertain).toMatchObject({ method: "project.edit", key: "c-1" });

    // The app restarts: only remote.json survives.
    const file = JSON.stringify({
      ...L.emptyClientState(),
      uncertain: { local: rig.state.uncertain },
    });
    const loaded = L.parseClientState(file);
    expect(loaded?.uncertain.local).toEqual(rig.state.uncertain);
    const restarted = new Rig({ uncertain: loaded?.uncertain.local ?? null }).connect();
    expect(restarted.sends).toEqual([]);
    restarted.hello();
    expect(restarted.sends.length).toBe(1);
    expect(restarted.sends[0]?.line).toBe(send?.line);
    expect(restarted.sends[0]).toMatchObject({ callId: null, durable: false });
    restarted.answer({ revision: 4 });
    expect(restarted.state.uncertain).toBeNull();
    expect(restarted.state.reconciled).toMatchObject({
      method: "project.edit",
      key: "c-1",
      outcome: "applied",
      kind: null,
    });
    expect(restarted.saves).toBeGreaterThan(1);

    // A later reconnect repeats nothing.
    restarted.exit(6);
    restarted.advance(500);
    restarted.hello();
    expect(restarted.sends.length).toBe(1);
  });

  it("the answer of the repeat becomes reconciled: refused with the kind, for example stale", () => {
    const rig = new Rig({
      uncertain: { id: "t-9", method: "project.edit", params: edit("c-2"), key: "c-2", sentAt: 1 },
    }).connected();
    rig.fail("stale", "The project changed.");
    expect(rig.state.reconciled).toMatchObject({
      outcome: "refused",
      kind: "stale",
      message: "The project changed.",
      key: "c-2",
    });
    expect(rig.state.uncertain).toBeNull();
  });

  it("a repeat that is cut off again stays stored and goes first again after the next hello", () => {
    const rig = new Rig({
      uncertain: { id: "t-9", method: "project.edit", params: edit("c-2"), key: "c-2", sentAt: 1 },
    }).connected();
    rig.exit(6);
    expect(rig.state.uncertain?.key).toBe("c-2");
    rig.advance(500);
    rig.hello();
    expect(rig.sends.length).toBe(2);
    expect(rig.sends[1]?.line).toBe(rig.sends[0]?.line);
    rig.answer({});
    rig.advance(10_000);
    expect(rig.sends.length).toBe(2);
  });

  it("a write whose save fails is not sent", () => {
    const rig = new Rig().connected();
    const id = rig.call("project.edit", edit("c-3"));
    rig.feed({ type: "saveFailed", callId: id });
    expect(rig.error(id).kind).toBe("internal");
    expect(rig.state.uncertain).toBeNull();
    expect(rig.state.inflight).toBeNull();
    const next = rig.call("project.list");
    expect(rig.sends.at(-1)?.callId).toBe(next);
  });

  it("a read is never stored and a reply clears the stored write", () => {
    const rig = new Rig().connected();
    rig.call("project.list");
    expect(rig.state.uncertain).toBeNull();
    expect(rig.sends[0]?.durable).toBe(false);
    rig.answer({ projects: [] });
    const id = rig.call("run.retry", { project: "p-1", run: "r-1", command: "cmd-1" });
    expect(rig.state.uncertain?.key).toBe("cmd-1");
    rig.answer({});
    expect(rig.state.uncertain).toBeNull();
    expect(rig.reply(id)).toEqual({ ok: true, result: {} });
  });
});

describe("refused and incompatible stop respawning", () => {
  // M4.
  it("exit 3 and a hello with protocol 2 are quiet for a minute and for ten", () => {
    const refused = new Rig().connect();
    refused.exit(3);
    const incompatible = new Rig().connect();
    incompatible.hello({ protocol: 2 });
    for (const rig of [refused, incompatible]) {
      const spawns = rig.spawned.length;
      rig.advance(60_000);
      expect(rig.spawned.length).toBe(spawns);
      rig.advance(600_000);
      expect(rig.spawned.length).toBe(spawns);
      expect(rig.timers.has("respawn")).toBe(false);
      expect(rig.timers.has("hello")).toBe(false);
    }
    expect(refused.state).toMatchObject({ state: "refused", reason: "key" });
    expect(incompatible.state).toMatchObject({ state: "incompatible", reason: "protocol" });
    expect(incompatible.written.filter((w) => w.gen === 1).length).toBe(1);
  });
});

describe("dispatch needs confirmation when the destination differs", () => {
  // M5.
  const impl = { provider: "claude", model: "opus-4" };
  const reg = { provider: "codex", model: null };
  const start = (over: Record<string, unknown> = {}) => ({
    project: "p-1",
    command: "cmd-1",
    base: 3,
    implementation: impl,
    regression: reg,
    ...over,
  });
  const stored: Destination = { host: FP, targets: ["claude/opus-4", "codex"] };

  it("builds sorted, distinct targets from the assignees", () => {
    expect(L.destinationOf("run.start", start(), FP)).toEqual(stored);
    expect(L.destinationOf("run.start", start({ regression: impl }), FP)).toEqual({
      host: FP,
      targets: ["claude/opus-4"],
    });
    expect(
      L.destinationOf(
        "run.start",
        start({
          implementation: { provider: "local", model: null },
          regression: { provider: "claude", model: null },
        }),
        FP,
      )?.targets,
    ).toEqual(["claude", "local"]);
    expect(
      L.destinationOf(
        "run.assign",
        { project: "p-1", run: "r", command: "c", task: "regression", assignment: reg },
        FP,
      ),
    ).toEqual({ host: FP, targets: ["codex"] });
    expect(L.destinationOf("run.retry", { project: "p-1" }, FP)).toBeNull();
    expect(L.destinationOf("run.start", start({ regression: { provider: "a b" } }), FP)).toBeNull();
  });

  it("sends when the destination equals the stored one", () => {
    const rig = new Rig().connected();
    const id = rig.call("run.start", start(), { previous: stored });
    expect(rig.sends[0]?.callId).toBe(id);
    expect(rig.sends[0]?.store).toBeNull();
  });

  it.each([
    ["a changed provider", { implementation: { provider: "codex", model: "opus-4" } }],
    ["a changed model", { implementation: { provider: "claude", model: "sonnet-4" } }],
    ["a model that is added", { regression: { provider: "codex", model: "o1" } }],
  ])("%s: unconfirmed with the destination and the previous one, nothing sent", (_name, change) => {
    const rig = new Rig().connected();
    const id = rig.call("run.start", start(change), { previous: stored });
    const error = rig.error(id);
    expect(error.kind).toBe("unconfirmed");
    expect(error.data?.previous).toEqual(stored);
    expect(error.data?.destination?.host).toBe(FP);
    expect(error.data?.destination?.targets).not.toEqual(stored.targets);
    expect(rig.sends).toEqual([]);
  });

  it("a changed host is a changed destination", () => {
    const rig = new Rig({ fingerprint: "1111-2222-3333-4444" }).connected();
    const id = rig.call("run.start", start(), { previous: stored });
    expect(rig.error(id).kind).toBe("unconfirmed");
    expect(rig.sends).toEqual([]);
  });

  it("the first dispatch of a project asks too", () => {
    const rig = new Rig().connected();
    const id = rig.call("run.start", start());
    expect(rig.error(id)).toMatchObject({
      kind: "unconfirmed",
      data: { destination: stored, previous: null },
    });
  });

  it("is sent with a matching confirm, and the destination is stored when it is forwarded", () => {
    const rig = new Rig().connected();
    const changed = start({ implementation: { provider: "codex", model: "o1" } });
    const destination = L.destinationOf("run.start", changed, FP) as Destination;
    const wrong = rig.call("run.start", changed, {
      previous: stored,
      confirm: { host: FP, targets: ["codex"] },
    });
    expect(rig.error(wrong).kind).toBe("unconfirmed");
    expect(rig.sends).toEqual([]);
    const id = rig.call("run.start", changed, { previous: stored, confirm: destination });
    expect(rig.sends[0]).toMatchObject({ callId: id, store: { project: "p-1", destination } });
  });

  it("run.assign is checked and run.retry and run.recheck are not", () => {
    const rig = new Rig().connected();
    const assign = {
      project: "p-1",
      run: "r-1",
      command: "c-1",
      task: "regression",
      assignment: { provider: "claude", model: null },
      expect: "x",
    };
    const id = rig.call("run.assign", assign, { previous: stored });
    expect(rig.error(id).kind).toBe("unconfirmed");
    rig.state = { ...rig.state, methods: [...rig.state.methods, "run.recheck"] };
    const retry = rig.call("run.retry", { project: "p-1", run: "r-1", command: "c-2" });
    expect(rig.sends[0]?.callId).toBe(retry);
    rig.answer({});
    const recheck = rig.call("run.recheck", {
      project: "p-1",
      run: "r-1",
      command: "c-3",
      base: 3,
      expect: { implementation: "a", regression: "b" },
    });
    expect(rig.sends[1]?.callId).toBe(recheck);
  });

  it("params that do not name their assignees are invalid", () => {
    const rig = new Rig().connected();
    const id = rig.call("run.start", { project: "p-1", command: "c", base: 3 });
    expect(rig.error(id).kind).toBe("invalid");
    expect(rig.sends).toEqual([]);
  });

  it("the confirmation rule", () => {
    expect(L.needsConfirmation(stored, stored, undefined)).toBe(false);
    expect(L.needsConfirmation(stored, null, stored)).toBe(false);
    expect(L.needsConfirmation(stored, null, null)).toBe(true);
    expect(L.needsConfirmation(stored, { host: FP, targets: ["codex"] }, undefined)).toBe(true);
    expect(
      L.sameDestination({ host: FP, targets: ["a", "b"] }, { host: FP, targets: ["b", "a"] }),
    ).toBe(false);
  });
});

describe("validation refuses bad hosts, methods and params", () => {
  // M6. The rules of docs/remote.md section 4, in their order: syntax, params, options and host,
  // the host's state, the method list, then the confirmation. Each case names its rule.
  const ctx: LS.CallContext = {
    known: (ref) => ref === "local" || ref === "h-0123456789abcdef",
    current: "local",
    addresses: ["100.64.0.9", "192.168.1.4", "127.0.0.1"],
    usedPorts: [47100],
    labels: ["This computer", "Desk"],
  };
  const refusal = (method: unknown, params: unknown, options?: unknown) => {
    const checked = L.checkCall(method, params, options, ctx);
    if (checked.ok)
      throw new Error("expected a refusal for " + JSON.stringify([method, params, options]));
    return checked.refusal.error;
  };

  it.each([
    ["not a string", 5],
    ["empty", ""],
    ["upper case first", "Project.list"],
    ["a digit", "project.list2"],
    ["a trailing dot", "project."],
    ["a double dot", "project..list"],
    ["a dash", "project-list"],
    ["65 characters", "a".repeat(65)],
  ])("method syntax: %s is invalid", (_name, method) => {
    expect(refusal(method, {})).toEqual({
      kind: "invalid",
      message: "The method name is not valid.",
    });
  });
  it("method syntax: 64 characters are allowed", () => {
    expect(L.checkCall("a".repeat(64), {}, undefined, ctx).ok).toBe(true);
    expect(L.checkCall("run.events", {}, undefined, ctx).ok).toBe(true);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["an array", []],
    ["a string", "x"],
    ["a class instance", new (class Box {})()],
  ])("params: %s is invalid", (_name, params) => {
    expect(refusal("project.list", params)).toEqual({
      kind: "invalid",
      message: "Params must be an object.",
    });
  });
  it("params: a value that cannot be written as JSON is invalid", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(refusal("project.list", loop).kind).toBe("invalid");
    expect(refusal("project.list", { n: 1n }).kind).toBe("invalid");
  });
  it("params: JSON above 16 MiB minus 1 KiB is invalid, below it is accepted", () => {
    const wrap = (size: number) => ({ text: "x".repeat(size - 11) });
    expect(L.checkCall("project.list", wrap(L.MAX_PARAMS_BYTES), undefined, ctx).ok).toBe(true);
    expect(refusal("project.list", wrap(L.MAX_PARAMS_BYTES + 1))).toEqual({
      kind: "invalid",
      message: "The request is too large. Narrow the selection.",
    });
    const wide = { text: "é".repeat(Math.ceil(L.MAX_PARAMS_BYTES / 2)) };
    expect(refusal("project.list", wide).kind).toBe("invalid");
  });

  it.each([
    ["a string", "local"],
    ["an array", []],
    ["null", null],
  ])("options: %s is invalid", (_name, options) => {
    expect(refusal("project.list", {}, options)).toEqual({
      kind: "invalid",
      message: "Options must be an object.",
    });
  });
  it("options: only host and confirm are accepted", () => {
    expect(refusal("project.list", {}, { hosts: "local" })).toEqual({
      kind: "invalid",
      message: "Unknown option.",
    });
  });
  it.each(["Local", "h-0123", "h-0123456789ABCDEF", "h-0123456789abcdefg", 7])(
    "options: host %j does not match the pattern",
    (host) => {
      expect(refusal("project.list", {}, { host }).kind).toBe("invalid");
    },
  );
  it("options: a well-formed host that is not known is not_found", () => {
    expect(refusal("project.list", {}, { host: "h-fedcba9876543210" })).toEqual({
      kind: "not_found",
      message: "Unknown host.",
    });
  });
  it("options: a known host is chosen, else the current one", () => {
    const named = L.checkCall("project.list", {}, { host: "h-0123456789abcdef" }, ctx);
    expect(named).toMatchObject({ ok: true, route: "host", host: "h-0123456789abcdef" });
    expect(
      L.checkCall("project.list", {}, {}, { ...ctx, current: "h-0123456789abcdef" }),
    ).toMatchObject({ host: "h-0123456789abcdef" });
    expect(L.checkCall("project.list", {}, undefined, ctx)).toMatchObject({ host: "local" });
  });
  it.each([
    ["a bad fingerprint", { host: "abcd-ABCD-ABCD-ABCD", targets: ["a"] }],
    ["a lower-case fingerprint", { host: "abab-abab-abab-abab", targets: ["a"] }],
    ["no targets", { host: FP, targets: [] }],
    ["five targets", { host: FP, targets: ["a", "b", "c", "d", "e"] }],
    ["a target with a space", { host: FP, targets: ["a b"] }],
    ["a target of 111 characters", { host: FP, targets: ["a".repeat(111)] }],
    ["a target that is a number", { host: FP, targets: [1] }],
    ["an extra field", { host: FP, targets: ["a"], note: "x" }],
    ["not an object", "x"],
  ])("options: confirm with %s is invalid", (_name, confirm) => {
    expect(refusal("run.start", {}, { confirm }).kind).toBe("invalid");
  });
  it("options: confirm with one to four targets of 1 to 110 characters is accepted", () => {
    for (const targets of [["a"], ["a", "b", "c", "d"], ["a".repeat(110)], ["claude/opus-4.1_x"]]) {
      expect(L.checkCall("run.start", {}, { confirm: { host: FP, targets } }, ctx).ok).toBe(true);
    }
  });

  it("the order: syntax before params before options", () => {
    expect(refusal("Bad", "x", "y").message).toBe("The method name is not valid.");
    expect(refusal("project.list", "x", "y").message).toBe("Params must be an object.");
    expect(refusal("project.list", {}, { host: "Local", extra: 1 }).message).toBe(
      "Unknown option.",
    );
  });

  describe("the host's state, then the method list, then the confirmation", () => {
    const call = (rig: Rig, method: string, params: Record<string, unknown> = {}) =>
      rig.error(rig.call(method, params));
    it("state comes first: a method that is not listed is away while the host is away", () => {
      const rig = new Rig();
      expect(call(rig, "nothing.here").kind).toBe("away");
    });
    it("a method that is not in methods is unsupported and is not sent", () => {
      const rig = new Rig().connected();
      rig.state = { ...rig.state, methods: ["hello"] };
      expect(call(rig, "project.list")).toEqual({
        kind: "unsupported",
        message: "This method is not available.",
      });
      expect(rig.sends).toEqual([]);
    });
    it("a method that is listed but not on the allow-list is unsupported, and shutdown never passes", () => {
      const rig = new Rig().connected();
      expect(rig.state.methods).toContain("shutdown");
      expect(call(rig, "shutdown").kind).toBe("unsupported");
      rig.state = { ...rig.state, methods: [...rig.state.methods, "made.up"] };
      expect(call(rig, "made.up").kind).toBe("unsupported");
      expect(L.ALLOWED_METHODS.has("shutdown")).toBe(false);
      expect(rig.sends).toEqual([]);
    });
    it("the method list comes before the confirmation", () => {
      const rig = new Rig().connected();
      rig.state = { ...rig.state, methods: ["hello"] };
      const id = rig.call("run.start", {
        project: "p-1",
        command: "c",
        base: 1,
        implementation: { provider: "local" },
        regression: { provider: "local" },
      });
      expect(rig.error(id).kind).toBe("unsupported");
    });
    it("a known method is forwarded", () => {
      const rig = new Rig().connected();
      const id = rig.call("project.list");
      expect(rig.sends[0]?.callId).toBe(id);
      expect(JSON.parse(rig.sends[0]?.line ?? "{}")).toMatchObject({
        jsonrpc: "2.0",
        protocol: 1,
        method: "project.list",
        params: {},
      });
    });
    it("the queue holds 32 waiting calls behind the one in flight; the next is invalid", () => {
      const rig = new Rig().connected();
      const ids = Array.from({ length: 34 }, () => rig.call("project.list"));
      expect(rig.state.queue.length).toBe(32);
      expect(rig.sends.length).toBe(1);
      expect(rig.error(ids[33] ?? 0)).toEqual({
        kind: "invalid",
        message: "Too many pending requests.",
      });
      expect(rig.replies.has(ids[32] ?? 0)).toBe(false);
      rig.answer({});
      expect(rig.state.queue.length).toBe(31);
      const again = rig.call("project.list");
      expect(rig.replies.has(again)).toBe(false);
      expect(rig.state.queue.length).toBe(32);
    });
    it("calls are answered in order, one at a time", () => {
      const rig = new Rig().connected();
      const a = rig.call("project.list");
      const b = rig.call("host.status");
      expect(rig.sends.length).toBe(1);
      rig.answer({ one: 1 });
      expect(rig.reply(a)).toEqual({ ok: true, result: { one: 1 } });
      expect(rig.sends[1]?.callId).toBe(b);
      rig.fail("not_found", "No such run.");
      expect(rig.reply(b)).toEqual({
        ok: false,
        error: { message: "No such run.", kind: "not_found" },
      });
    });
  });

  describe("hosts.* takes exactly its own params", () => {
    it.each([
      ["hosts.list", { x: 1 }],
      ["hosts.addresses", { x: 1 }],
      ["hosts.select", {}],
      ["hosts.select", { host: "local", extra: 1 }],
      ["hosts.connect", { host: "nope" }],
      ["hosts.disconnect", { host: 3 }],
      ["hosts.unpair", { host: "Local" }],
      ["hosts.destination", { project: "bad id" }],
      ["hosts.destination", { project: "" }],
      ["hosts.destination", { project: "a".repeat(81) }],
      ["hosts.seen", { host: "local", run: "run 1" }],
      ["hosts.seen", { host: "local", run: "r-1", seq: -1 }],
      ["hosts.seen", { host: "local", run: "r-1", seq: 1.5 }],
      ["hosts.seen", { host: "local", run: "r-1", seq: 2 ** 53 }],
      ["hosts.seen", { host: "local", run: "r-1", seq: "3" }],
      ["hosts.seen", { run: "r-1" }],
      ["hosts.pairFinish", { name: "Desk", code: "x".repeat(201) }],
      ["hosts.pairFinish", { name: "Desk", code: "lemonh1 ab;rm" }],
      ["hosts.pairFinish", { name: "Desk", code: "" }],
      ["hosts.pairFinish", { name: "", code: "abcd" }],
      ["hosts.pairFinish", { name: "Desk", code: "abcd", replace: "yes" }],
    ])("%s %j is invalid", (method, params) => {
      expect(refusal(method, params).kind).toBe("invalid");
    });
    it("an unknown host is not_found", () => {
      expect(refusal("hosts.connect", { host: "h-fedcba9876543210" }).kind).toBe("not_found");
      expect(refusal("hosts.seen", { host: "h-fedcba9876543210", run: "r" }).kind).toBe(
        "not_found",
      );
    });
    it("accepts the documented shapes", () => {
      for (const [method, params] of [
        ["hosts.list", {}],
        ["hosts.select", { host: "h-0123456789abcdef" }],
        ["hosts.seen", { host: "local", run: "r-1" }],
        ["hosts.seen", { host: "local", run: "r-1", seq: 2 ** 53 - 1 }],
        ["hosts.destination", { project: "p_1-x" }],
        ["hosts.pairFinish", { name: "Desk", code: "lemonh1 ab12-cd\n34", replace: true }],
      ] as const) {
        expect(L.checkCall(method, params, undefined, ctx)).toMatchObject({
          ok: true,
          route: "client",
          method,
        });
      }
    });
    it.each([
      ["a name with a control character", { name: "De\u0007sk", address: "100.64.0.9" }],
      ["an empty name after trimming", { name: "   ", address: "100.64.0.9" }],
      ["a name of 65 bytes", { name: "é".repeat(32) + "a", address: "100.64.0.9" }],
      ["a label in use", { name: " desk ", address: "100.64.0.9" }],
      ["the local label, ignoring case", { name: "this COMPUTER", address: "100.64.0.9" }],
      ["an address that is not offered", { name: "Lap", address: "8.8.8.8" }],
      ["an address that is not a string", { name: "Lap", address: 4 }],
      ["a port below 1024", { name: "Lap", address: "100.64.0.9", port: 1023 }],
      ["a port above 65535", { name: "Lap", address: "100.64.0.9", port: 65536 }],
      ["a port that is not whole", { name: "Lap", address: "100.64.0.9", port: 47101.5 }],
      ["a port another host uses", { name: "Lap", address: "100.64.0.9", port: 47100 }],
    ])("hosts.pairBegin with %s is invalid", (_name, params) => {
      expect(refusal("hosts.pairBegin", params).kind).toBe("invalid");
    });
    it("hosts.pairBegin accepts a name of 64 bytes, an offered address and a free port", () => {
      expect(
        L.checkCall(
          "hosts.pairBegin",
          { name: "é".repeat(32), address: "192.168.1.4", port: 1024 },
          undefined,
          ctx,
        ).ok,
      ).toBe(true);
      expect(
        L.checkCall("hosts.pairBegin", { name: "Lap", address: "127.0.0.1" }, undefined, ctx).ok,
      ).toBe(true);
    });
    it("the default port is the lowest free one from 47100 to 47107", () => {
      expect(L.defaultPort([])).toBe(47100);
      expect(L.defaultPort([47100, 47102])).toBe(47101);
      expect(L.defaultPort([47100, 47101, 47102, 47103, 47104, 47105, 47106])).toBe(47107);
      expect(L.defaultPort([47100, 47101, 47102, 47103, 47104, 47105, 47106, 47107])).toBeNull();
    });
    it("addresses: tailnet first, then private, then loopback, and nothing else", () => {
      expect(
        L.offeredAddresses([
          "127.0.0.1",
          "192.168.1.2",
          "8.8.8.8",
          "100.64.0.1",
          "10.0.0.2",
          "100.128.0.1",
          "172.32.0.1",
          "172.16.0.1",
          "fe80::1",
          "100.127.255.255",
        ]),
      ).toEqual([
        "100.127.255.255",
        "100.64.0.1",
        "10.0.0.2",
        "172.16.0.1",
        "192.168.1.2",
        "127.0.0.1",
      ]);
    });
  });
});

describe("seen is a persisted maximum", () => {
  // M7.
  it("keeps 9 against a report of 7, takes 12, and survives a restart", () => {
    let seen: Record<string, number> = {};
    const key = "local/r-1";
    let result = L.mergeSeen(seen, key, 9);
    expect(result).toMatchObject({ seq: 9, previous: null, changed: true });
    seen = result.seen;
    result = L.mergeSeen(seen, key, 7);
    expect(result).toMatchObject({ seq: 9, previous: 9, changed: false });
    seen = result.seen;
    const file = L.parseClientState(JSON.stringify({ ...L.emptyClientState(), seen }));
    expect(file?.seen).toEqual({ [key]: 9 });
    result = L.mergeSeen(file?.seen ?? {}, key, undefined);
    expect(result).toMatchObject({ seq: 9, previous: 9, changed: false });
    result = L.mergeSeen(file?.seen ?? {}, key, 12);
    expect(result).toMatchObject({ seq: 12, previous: 9, changed: true });
    const again = L.parseClientState(
      JSON.stringify({ ...L.emptyClientState(), seen: result.seen }),
    );
    expect(again?.seen[key]).toBe(12);
    expect(L.mergeSeen(again?.seen ?? {}, key, 12).changed).toBe(false);
  });
  it("a run that was never reported reads as 0 with no previous value", () => {
    expect(L.mergeSeen({}, "local/r-9", undefined)).toMatchObject({ seq: 0, previous: null });
    expect(L.mergeSeen({}, "local/r-9", 0)).toMatchObject({
      seq: 0,
      previous: null,
      changed: true,
    });
  });
  it("the counters are bounded: the oldest are dropped", () => {
    const seen: Record<string, number> = {};
    for (let i = 0; i < L.MAX_SEEN; i += 1) seen["local/r-" + i] = i + 1;
    const next = L.mergeSeen(seen, "local/r-new", 5).seen;
    expect(Object.keys(next).length).toBe(L.MAX_SEEN);
    expect(next["local/r-0"]).toBeUndefined();
    expect(next["local/r-1"]).toBe(2);
    expect(next["local/r-new"]).toBe(5);
  });
});

describe("clock offset is display only", () => {
  // M8.
  const script = (offset: number) => {
    const rig = new Rig().connect();
    rig.exit(2);
    rig.advance(500);
    rig.exit(6);
    rig.advance(1000);
    rig.hello({ time: rig.now + offset });
    const polled = [rig.call("run.events"), rig.call("run.list"), rig.call("host.status")];
    for (let i = 0; i < 3; i += 1) rig.answer({ n: i });
    rig.exit(6);
    const respawn = (rig.timers.get("respawn") ?? 0) - rig.now;
    return { rig, polled, respawn };
  };
  it("an offset of +1 h changes neither the order of replies nor the backoff", () => {
    const plain = script(0);
    const shifted = script(3_600_000);
    expect(shifted.respawn).toBe(plain.respawn);
    const order = (r: ReturnType<typeof script>) =>
      r.rig.all
        .filter((e) => e.type === "send")
        .map((e) => JSON.parse((e as { line: string }).line).method);
    expect(order(shifted)).toEqual(order(plain));
    expect(order(plain)).toEqual(["run.events", "run.list", "host.status"]);
    const kinds = (r: ReturnType<typeof script>) =>
      r.rig.all.map((e) => (e.type === "timer" ? e.type + e.name + e.ms : e.type));
    expect(kinds(shifted)).toEqual(kinds(plain));
    expect(shifted.rig.state.backoff).toBe(plain.rig.state.backoff);
  });
  it("the offset is hello.time minus the middle of the exchange, and the note appears above 120 s", () => {
    const rig = new Rig().connect();
    rig.now += 400;
    rig.hello({ time: rig.now - 200 + 3_600_000 });
    expect(rig.state.clockOffsetMs).toBe(3_600_000);
    expect(L.view(rig.state).detail).toBe("Connected. This computer's clock differs by 60 min.");
    expect(L.clockNote("L", 120_000)).toBeNull();
    expect(L.clockNote("L", -121_000)).toBe("L's clock differs by 2 min.");
    expect(L.clockNote("L", null)).toBeNull();
    const calm = new Rig().connected();
    expect(L.view(calm.state).detail).toBe("Connected.");
    expect(L.view(calm.state).clockOffsetMs).toBe(0);
  });
});

describe("the pieces", () => {
  it("scrub removes keys, addresses, ports, paths and pairing codes and keeps ordinary words", () => {
    const text = scrubInput();
    const out = L.scrub(text);
    for (const secret of [
      "ab".repeat(16),
      "100.64.0.9",
      "47100",
      "/home/ann",
      "C:\\Users\\ann",
      "\\\\server\\share",
      "fd7a:115c:a1e0::1",
      "lemonc1",
      "~/lemon",
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain("claude/opus");
    expect(out).toContain("The project changed");
  });
  it("parseReply reads results, errors and lines that are no reply", () => {
    expect(L.parseReply('{"jsonrpc":"2.0","id":"a","result":{"x":1}}')).toEqual({
      id: "a",
      ok: true,
      result: { x: 1 },
    });
    expect(L.parseReply('{"id":"a","error":{"message":"No.","data":{"kind":"stale"}}}')).toEqual({
      id: "a",
      ok: false,
      message: "No.",
      kind: "stale",
    });
    expect(
      L.parseReply('{"id":"a","error":{"message":"No.","data":{"kind":"weird"}}}'),
    ).toMatchObject({ kind: "internal" });
    expect(L.parseReply("not json")).toEqual({ id: null });
    expect(L.parseReply('{"id":5}')).toEqual({ id: null });
    expect(L.parseReply('{"id":"a"}')).toEqual({ id: null });
  });
  it("parseClientState refuses what it should not trust", () => {
    const good = L.emptyClientState();
    expect(L.parseClientState(JSON.stringify(good))).toEqual(good);
    for (const bad of [
      "",
      "[]",
      '{"version":2}',
      JSON.stringify({ ...good, current: "h-short" }),
      JSON.stringify({ ...good, seen: { "local/r": -1 } }),
      JSON.stringify({ ...good, seen: { "local/r": 1.5 } }),
      JSON.stringify({ ...good, hosts: { local: { autoConnect: "yes" } } }),
      JSON.stringify({ ...good, hosts: { nope: { autoConnect: true } } }),
      JSON.stringify({ ...good, confirmed: { "p-1": { host: "x", targets: ["a"] } } }),
      JSON.stringify({
        ...good,
        uncertain: { local: { id: "a", method: "Bad", params: {}, key: "k", sentAt: 1 } },
      }),
      '{"version":1,"current":"local","hosts":{},"seen":{"__proto__":1},"confirmed":{},"uncertain":{}}',
    ]) {
      expect(L.parseClientState(bad)).toBeNull();
    }
    const withData = {
      ...good,
      hosts: { local: { autoConnect: false } },
      seen: { "local/r-1": 3 },
      confirmed: { "p-1": { host: FP, targets: ["codex"] } },
    };
    expect(L.parseClientState(JSON.stringify(withData))).toEqual(withData);
  });
  it("the fingerprint is the ref in upper case, in groups of four", () => {
    expect(L.fingerprintOfRef("h-3f2a9c1177d01b4e")).toBe("3F2A-9C11-77D0-1B4E");
    expect(L.fingerprintFromHex("3f2a9c1177d01b4e")).toBe("3F2A-9C11-77D0-1B4E");
  });
  it("the view carries no key and no address", () => {
    const rig = new Rig({ ref: "h-0123456789abcdef", label: "Desk" }).connected();
    const text = JSON.stringify(L.view(rig.state));
    expect(text).not.toContain(KEY);
    expect(Object.keys(L.view(rig.state)).sort()).toEqual(
      [
        "autoConnect",
        "clockOffsetMs",
        "detail",
        "fingerprint",
        "label",
        "lastConnected",
        "local",
        "methods",
        "os",
        "port",
        "protocol",
        "reason",
        "reconciled",
        "ref",
        "since",
        "state",
        "uncertain",
        "version",
      ].sort(),
    );
  });
});

function scrubInput(): string {
  return [
    "bind failed for 100.64.0.9:47100",
    "root /home/ann/.local/share/LEMON/host",
    "or C:\\Users\\ann\\LEMON and \\\\server\\share\\x",
    "key " + "ab".repeat(32),
    "addr fd7a:115c:a1e0::1",
    "code lemonc1" + "ab".repeat(42),
    "at ~/lemon/hosts",
    "use claude/opus. The project changed",
  ].join("\n");
}
