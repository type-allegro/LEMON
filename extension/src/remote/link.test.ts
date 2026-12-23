// RM10 (docs/extension.md section 15.6): the remote connection of section 15.2 follows every row
// of the table of docs/remote.md section 4, keeps one call in flight with at most 32 waiting,
// rejects at once while desktop does not answer, and sends the uncertain write again, verbatim,
// after the next `hello`. A fake child and fake timers stand in for `lemon-host client`.
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { ChildLike } from "../client";
import { sayRefusalsWith } from "../refusal";
import { REMOTE_COMMANDS } from "./index";
import {
  BACKOFF_MS,
  CALL_MS,
  FIRST_HELLO_MS,
  KILL_AFTER_MS,
  RemoteError,
  RemoteLink,
  SERVE_EVERY_MS,
  backoffMs,
  fingerprintOf,
  initialModel,
  memoryStore,
  reduce,
  refOf,
  type LinkEffect,
  type LinkEvent,
  type LinkModel,
  type LinkStateName,
} from "./link";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const en = read("package.nls.json");
const ko = read("package.nls.ko.json");

/** The English and Korean palette titles of a contributed command. */
function titles(id: string): [string, string] {
  const command = manifest.contributes.commands.find((c: { command: string }) => c.command === id);
  const key = String(command?.title ?? "").replace(/^%|%$/g, "");
  return [en[key], ko[key]];
}

const NOW = 1_000_000;

function model(state: LinkStateName, patch: Partial<LinkModel> = {}): LinkModel {
  return { ...initialModel(), state, answered: state === "connected", ...patch };
}

function step(from: LinkModel, event: LinkEvent, now = NOW) {
  const { model: to, effects } = reduce(from, event, now);
  return { to, effects: effects.map((effect) => effect.type), raw: effects };
}

describe("RM10 the table of docs/remote.md section 4", () => {
  it("idle, connect: connecting, spawn and hello", () => {
    const { to, effects } = step(model("idle"), { type: "connect" });
    expect(to.state).toBe("connecting");
    expect(effects).toEqual(["spawn"]);
  });

  it("connecting and lost, hello OK: connected, the uncertain write first, the backoff reset", () => {
    for (const from of ["connecting", "lost"] as const) {
      const { to, effects } = step(model(from, { failures: 3, lostAt: 5 }), {
        type: "hello",
        ok: true,
      });
      expect(to).toMatchObject({ state: "connected", failures: 0, lostAt: null, answered: true });
      expect(effects).toEqual(["flush"]);
    }
  });

  it("connecting, exit 2, 4, 5, 6 or the first-hello timer: connecting, respawn after the backoff", () => {
    const reasons = { 2: "waiting", 4: "address", 5: "starting", 6: "dropped" } as const;
    for (const [code, reason] of Object.entries(reasons)) {
      const { to, raw } = step(model("connecting"), { type: "exit", code: Number(code) });
      expect(to).toMatchObject({ state: "connecting", reason, failures: 1, retryAt: NOW + 500 });
      expect(raw).toContainEqual({ type: "respawn", delayMs: 500 });
    }
    const timer = step(model("connecting"), { type: "firstHelloTimeout" });
    expect(timer.to).toMatchObject({ state: "connecting", reason: "timeout" });
    expect(timer.effects).toEqual(["respawn"]);
  });

  it("connecting, exit 5: start serve, at most every 10 s", () => {
    const first = step(model("connecting"), { type: "exit", code: 5 });
    expect(first.effects).toEqual(["startServe", "respawn"]);
    const soon = step(first.to, { type: "exit", code: 5 }, NOW + SERVE_EVERY_MS - 1);
    expect(soon.effects).toEqual(["respawn"]);
    const later = step(first.to, { type: "exit", code: 5 }, NOW + SERVE_EVERY_MS);
    expect(later.effects).toEqual(["startServe", "respawn"]);
  });

  it("connected, any exit but 1 and 3 or a call past 35 s: lost, away for every call, respawn", () => {
    for (const code of [0, 2, 4, 5, 6]) {
      const { to, effects } = step(model("connected", { failures: 0 }), { type: "exit", code });
      expect(to).toMatchObject({ state: "lost", lostAt: NOW, failures: 1, retryAt: NOW + 500 });
      expect(effects).toEqual(["rejectAll", "respawn"]);
    }
    const late = step(model("connected"), { type: "callTimeout" });
    expect(late.to).toMatchObject({ state: "lost", reason: "timeout", lostAt: NOW });
    expect(late.effects).toEqual(["rejectAll", "respawn"]);
  });

  it("lost, exit 2, 4, 5 or 6: lost, respawn after the next backoff", () => {
    let from = model("lost", { failures: 1, lostAt: NOW - 1000 });
    const delays: number[] = [];
    for (const code of [2, 4, 5, 6, 6]) {
      const { to, raw, effects } = step(from, { type: "exit", code });
      expect(to.state).toBe("lost");
      expect(to.lostAt).toBe(NOW - 1000);
      expect(effects).toEqual(["respawn"]);
      delays.push((raw[0] as Extract<LinkEffect, { type: "respawn" }>).delayMs);
      from = to;
    }
    expect(delays).toEqual([1000, 2000, 4000, 5000, 5000]);
  });

  it("connecting, connected and lost, exit 3 or exit 1 before hello: refused, no respawn", () => {
    for (const from of ["connecting", "connected", "lost"] as const) {
      const key = step(model(from), { type: "exit", code: 3 });
      expect(key.to).toMatchObject({ state: "refused", reason: "key" });
      expect(key.effects).toEqual([]);
    }
    for (const from of ["connecting", "lost"] as const) {
      const setup = step(model(from, { answered: false }), { type: "exit", code: 1 });
      expect(setup.to).toMatchObject({ state: "refused", reason: "setup" });
      expect(setup.effects).toEqual([]);
    }
  });

  it("connected, exit 1: lost with reason dropped, respawn", () => {
    const { to, effects } = step(model("connected"), { type: "exit", code: 1 });
    expect(to).toMatchObject({ state: "lost", reason: "dropped" });
    expect(effects).toEqual(["rejectAll", "respawn"]);
  });

  it("connecting and lost, hello with another protocol or another host: incompatible, closed", () => {
    for (const from of ["connecting", "lost"] as const) {
      for (const reason of ["protocol", "identity"] as const) {
        const { to, effects } = step(model(from), { type: "hello", ok: false, reason });
        expect(to).toMatchObject({ state: "incompatible", reason, retryAt: null });
        expect(effects).toEqual(["close"]);
      }
    }
  });

  it("any but idle, disconnect: idle, closed, autoConnect off", () => {
    for (const from of ["connecting", "connected", "lost", "refused", "incompatible"] as const) {
      const { to, effects } = step(model(from), { type: "disconnect" });
      expect(to).toMatchObject({ state: "idle", autoConnect: false });
      expect(effects).toEqual(["close"]);
    }
    expect(step(model("idle"), { type: "disconnect" }).effects).toEqual([]);
  });

  it("refused and incompatible, retry or Pair again: connecting, spawn", () => {
    for (const from of ["refused", "incompatible"] as const) {
      for (const type of ["retry", "paired"] as const) {
        const { to, effects } = step(model(from), { type });
        expect(to.state).toBe("connecting");
        expect(effects).toEqual(["spawn"]);
      }
    }
  });

  it("Retry now while connecting or lost spawns at once (section 15.4); in idle it connects", () => {
    for (const from of ["connecting", "lost"] as const) {
      const { to, effects } = step(model(from, { retryAt: NOW + 4000, failures: 3 }), {
        type: "retry",
      });
      expect(to).toMatchObject({ state: from, retryAt: null, failures: 3 });
      expect(effects).toEqual(["spawn"]);
    }
    expect(step(model("idle"), { type: "retry" }).to.state).toBe("connecting");
    expect(step(model("connected"), { type: "retry" }).effects).toEqual([]);
  });

  it("any, unpair: removed, closed, pair remove, the uncertain write dropped", () => {
    for (const from of ["idle", "connecting", "connected", "lost", "refused"] as const) {
      const { to, effects } = step(model(from), { type: "unpair" });
      expect(to.state).toBe("removed");
      expect(effects).toEqual(["close", "pairRemove", "dropUncertain"]);
    }
  });

  it("any, quit: every child closed, autoConnect unchanged", () => {
    const { to, effects } = step(model("connected", { autoConnect: true }), { type: "quit" });
    expect(to.autoConnect).toBe(true);
    expect(effects).toEqual(["close"]);
  });

  it("the backoff is 0.5, 1, 2, 4 and then 5 s", () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(backoffMs)).toEqual([
      500, 1000, 2000, 4000, 5000, 5000, 5000,
    ]);
    expect(BACKOFF_MS).toEqual([500, 1000, 2000, 4000, 5000]);
  });

  it("the ref and fingerprint come from SHA-256 of the key", () => {
    const key = "11".repeat(32);
    expect(refOf(key)).toMatch(/^h-[0-9a-f]{16}$/);
    expect(fingerprintOf(key)).toBe(refOf(key).slice(2).toUpperCase().match(/.{4}/g)!.join("-"));
  });
});

// A fake `lemon-host client`: lines written to stdin are kept, lines are answered on stdout.
class FakeChild extends EventEmitter implements ChildLike {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  ended = false;
  readonly written: Record<string, any>[] = [];
  constructor() {
    super();
    let buffer = "";
    this.stdin.on("data", (data: Buffer) => {
      buffer += data.toString("utf8");
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        this.written.push(JSON.parse(buffer.slice(0, at)));
        buffer = buffer.slice(at + 1);
      }
    });
    this.stdin.on("finish", () => {
      this.ended = true;
    });
  }
  kill(): boolean {
    this.killed = true;
    return true;
  }
  answer(id: string, result: unknown): void {
    this.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  }
  refuse(id: string, kind: string, message: string, coded?: unknown): void {
    this.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message, data: { kind, ...(coded ? { coded } : {}) } },
      }) + "\n",
    );
  }
  exit(code: number): void {
    this.emit("close", code, null);
  }
  /** The last written request of a method. */
  last(method: string): Record<string, any> {
    const found = this.written.filter((line) => line.method === method).at(-1);
    if (!found) throw new Error(`no ${method} was written`);
    return found;
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const PEER = "ab".repeat(32);

function harness(options: { store?: ReturnType<typeof memoryStore>; time?: number } = {}) {
  let clock = 5_000_000;
  const timers: { at: number; fn: () => void; handle: number }[] = [];
  let handles = 0;
  const children: FakeChild[] = [];
  const served: number[] = [];
  const removed: number[] = [];
  const link = new RemoteLink({
    binary: "/opt/lemon/lemon-host",
    root: "/home/user/.lemon",
    host: "desktop",
    peerKey: PEER,
    now: () => clock,
    timers: {
      set: (fn, ms) => {
        handles += 1;
        timers.push({ at: clock + ms, fn, handle: handles });
        return handles;
      },
      clear: (handle) => {
        const at = timers.findIndex((timer) => timer.handle === handle);
        if (at >= 0) timers.splice(at, 1);
      },
    },
    spawn: (command, args) => {
      expect(command).toBe("/opt/lemon/lemon-host");
      expect(args).toEqual(["client", "--root", "/home/user/.lemon", "--host", "desktop"]);
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    store: options.store,
    startServe: async () => {
      served.push(clock);
    },
    pairRemove: async () => {
      removed.push(clock);
    },
  });
  const advance = async (ms: number) => {
    const end = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      clock = next.at;
      next.fn();
      await tick();
    }
    clock = end;
    await tick();
  };
  const child = () => children.at(-1)!;
  /** Desktop, 2 s ahead, answers the newest `hello` `ms` after now. */
  const answerHello = async (ms = 20, patch: Record<string, unknown> = {}) => {
    await tick();
    clock += ms;
    child().answer(child().last("hello").id, {
      protocol: 1,
      host: PEER,
      remote: true,
      methods: ["hello", "journal.wait", "approval.decide"],
      time: clock + 2000,
      started: 42,
      ...patch,
    });
    await tick();
  };
  /** Answers the newest child's hello as desktop with the pinned key, and the one for the clock. */
  const hello = async (patch: Record<string, unknown> = {}) => {
    await answerHello(20, patch);
    if (link.state === "connected" && child().written.at(-1)?.method === "hello")
      await answerHello();
  };
  const now = () => clock;
  return { link, children, child, advance, answerHello, hello, served, removed, timers, now };
}

describe("RM10 the remote link against a fake client", () => {
  it("connects with hello, keeps the methods, the clock offset and the round trip", async () => {
    const h = harness();
    h.link.start();
    expect(h.link.state).toBe("connecting");
    expect(h.child().last("hello")).toMatchObject({ protocol: 1, method: "hello", params: {} });
    await h.hello();
    expect(h.link.state).toBe("connected");
    expect(h.link.methods).toEqual(["hello", "journal.wait", "approval.decide"]);
    expect(h.link.clockOffsetMs).toBe(2010);
    expect(h.link.rttMs).toBe(20);
    expect(h.link.started).toBe(42);
  });

  it("does not count the wait for desktop's dial as a difference of the clocks", async () => {
    const h = harness();
    h.link.start();
    await h.advance(16_000);
    await h.answerHello();
    expect(h.link.state).toBe("connected");
    expect([h.link.clockOffsetMs, h.link.rttMs]).toEqual([null, null]);
    const news = vi.fn();
    h.link.onChange(news);
    await h.answerHello();
    expect([h.link.clockOffsetMs, h.link.rttMs]).toEqual([2010, 20]);
    expect(news).toHaveBeenCalledTimes(1);
    // After a cut the times keep their shift until desktop has told its time again.
    h.child().exit(6);
    await h.advance(500);
    await h.advance(9_000);
    await h.answerHello();
    expect([h.link.state, h.link.clockOffsetMs]).toEqual(["connected", 2010]);
    await h.answerHello(40);
    expect(h.link.clockOffsetMs).toBe(2020);
  });

  it("asks for the time again while a round trip was long, and keeps the shortest", async () => {
    const h = harness();
    h.link.start();
    await h.answerHello();
    const asked = () => h.child().written.filter((line) => line.method === "hello").length - 1;
    const offsets: (number | null)[] = [];
    for (const ms of [3000, 5000, 1000]) {
      await h.answerHello(ms);
      offsets.push(h.link.clockOffsetMs);
      await h.advance(1000);
    }
    expect(offsets).toEqual([3500, 3500, 2500]);
    expect(asked()).toBe(4);
    await h.answerHello(300);
    expect(h.link.clockOffsetMs).toBe(2150);
    await h.advance(60_000);
    expect(asked()).toBe(4);
  });

  it("refuses another host's key: incompatible, closed, no respawn", async () => {
    const h = harness();
    h.link.start();
    await h.hello({ host: "cd".repeat(32) });
    expect(h.link.model).toMatchObject({ state: "incompatible", reason: "identity" });
    expect(h.child().ended).toBe(true);
    await h.advance(60_000);
    expect(h.children).toHaveLength(1);
  });

  it("keeps one call in flight in order, with at most 32 waiting", async () => {
    const h = harness();
    h.link.start();
    await h.hello();
    const first = h.link.call("journal.status", {});
    const second = h.link.call("journal.workspaces", {});
    await tick();
    expect(h.child().written.map((line) => line.method)).toEqual([
      "hello",
      "hello",
      "journal.status",
    ]);
    expect(h.link.idle()).toBe(false);
    for (let i = 0; i < 31; i++) void h.link.call("journal.status", {}).catch(() => undefined);
    await expect(h.link.call("journal.status", {})).rejects.toMatchObject({
      kind: "invalid",
      message: "Too many pending requests.",
    });
    h.child().answer(h.child().last("journal.status").id, { ok: 1 });
    expect(await first).toEqual({ ok: 1 });
    await tick();
    expect(h.child().written.at(-1)?.method).toBe("journal.workspaces");
    h.child().refuse(h.child().last("journal.workspaces").id, "notFound", "No such workspace.");
    await expect(second).rejects.toMatchObject({ kind: "notFound", answered: true });
  });

  it("says a refusal of desktop's host in the person's language", async () => {
    sayRefusalsWith(({ code, args }) => `${code} ${JSON.stringify(args)}`);
    try {
      const h = harness();
      h.link.start();
      await h.hello();
      const read = h.link.call("journal.file", {});
      await tick();
      h.child().refuse(h.child().last("journal.file").id, "not_found", "No file.", {
        code: "file.refused.none",
        args: { path: "a.ts" },
        text: "No file.",
      });
      await expect(read).rejects.toMatchObject({
        kind: "not_found",
        answered: true,
        message: 'file.refused.none {"path":"a.ts"}',
      });
    } finally {
      sayRefusalsWith(null);
    }
  });

  it("rejects at once while desktop does not answer, naming the host and its state", async () => {
    const h = harness();
    const error = await h.link.call("journal.status", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RemoteError);
    expect(error).toMatchObject({ kind: "away", data: { host: refOf(PEER), state: "idle" } });
    h.link.start();
    h.child().exit(3);
    await tick();
    await expect(h.link.call("journal.status", {})).rejects.toMatchObject({ kind: "refused" });
  });

  it("whatever ends a connected link, no call waits for a child that is gone", async () => {
    const ends: [string, (h: ReturnType<typeof harness>) => void, LinkStateName][] = [
      ["unpair", (h) => h.link.unpair(), "removed"],
      ["disconnect", (h) => h.link.disconnect(), "idle"],
      ["dispose", (h) => h.link.dispose(), "connected"],
      ["another host's key", (h) => h.child().exit(3), "refused"],
      ["a dropped connection", (h) => h.child().exit(6), "lost"],
    ];
    for (const [name, end, state] of ends) {
      const h = harness();
      h.link.start();
      await h.hello();
      const outcomes: string[] = [];
      const note = (what: string) => (error: unknown) => {
        outcomes.push(`${what}: ${(error as RemoteError).kind}`);
      };
      h.link.call("journal.session", { id: 1 }).catch(note("sent"));
      h.link.call("flow.graph", {}).catch(note("queued"));
      await tick();
      expect(h.child().written.at(-1)?.method, name).toBe("journal.session");
      end(h);
      await tick();
      expect(outcomes, name).toEqual(["sent: away", "queued: away"]);
      expect(h.link.state, name).toBe(state);
      // Nor does a call made afterwards.
      h.link.call("journal.session", { id: 1 }).catch(note("later"));
      await tick();
      expect(outcomes.at(-1), name).toBe(`later: ${state === "refused" ? "refused" : "away"}`);
      h.link.dispose();
    }
  });

  it("a dropped connection rejects with away, and only the sent write is uncertain", async () => {
    const store = memoryStore();
    const h = harness({ store });
    h.link.start();
    await h.hello();
    const params = { approval: "a1", decision: "allow", change: "c-1" };
    const write = h.link.call("approval.decide", params).catch((e: unknown) => e);
    const queued = h.link.call("journal.decide", { change: "c-2" }).catch((e: unknown) => e);
    await tick();
    const sent = h.child().last("approval.decide");
    expect(store.get()).toMatchObject({
      id: sent.id,
      method: "approval.decide",
      key: "c-1",
      params,
    });
    // Nothing dropped yet: the write is on its way, not in doubt.
    expect(h.link.uncertain).toBeNull();
    h.child().exit(6);
    await tick();
    expect(h.link.model).toMatchObject({ state: "lost", failures: 1 });
    expect(h.link.uncertain).toMatchObject({ method: "approval.decide", key: "c-1" });
    expect(await write).toMatchObject({
      kind: "away",
      data: { uncertain: { method: "approval.decide", key: "c-1" } },
    });
    expect(((await queued) as RemoteError).data.uncertain).toBeUndefined();
    // The backoff passes, a new child says hello, and the same request goes first, verbatim.
    await h.advance(499);
    expect(h.children).toHaveLength(1);
    await h.advance(1);
    expect(h.children).toHaveLength(2);
    await h.hello();
    // A call made while the replay is in flight waits for it.
    void h.link.call("journal.status", {}).catch(() => undefined);
    await tick();
    const replay = h.child().written[1]!;
    expect(replay).toEqual({ ...sent });
    expect(h.child().written).toHaveLength(2);
    // The link stands again, and the write stays in doubt until desktop has answered it.
    expect(h.link.uncertain).toMatchObject({ key: "c-1" });
    h.child().answer(replay.id, { approval: { state: "approved" } });
    await tick();
    expect(h.link.uncertain).toBeNull();
    expect(h.link.reconciled).toMatchObject({
      method: "approval.decide",
      key: "c-1",
      outcome: "applied",
      // What desktop answered is kept: a start names the Run it made (section 14.2).
      result: { approval: { state: "approved" } },
    });
    expect(store.get()).toBeNull();
    await h.answerHello();
    expect(h.child().written.at(-1)?.method).toBe("journal.status");
  });

  it("an answer alone is no news, so what reads again on news comes to rest", async () => {
    const h = harness();
    h.link.start();
    await h.hello();
    const news = vi.fn(() => void h.link.call("changes.list", {}).catch(() => undefined));
    h.link.onChange(news);
    void h.link.call("changes.list", {});
    for (let i = 0; i < 3; i++) {
      await tick();
      h.child().answer(h.child().last("changes.list").id, {});
    }
    await tick();
    expect(news).not.toHaveBeenCalled();
    expect(
      h
        .child()
        .written.slice(2)
        .map((line) => line.method),
    ).toEqual(["changes.list"]);
    // The answer to a write is: it changed what desktop shows.
    const write = h.link.call("approval.decide", { approval: "a1", change: "c-1" });
    await tick();
    h.child().answer(h.child().last("approval.decide").id, {});
    await write;
    expect(news).toHaveBeenCalledTimes(1);
  });

  it("stays under the 20 requests a second and the burst of 40 that desktop's host takes", async () => {
    const h = harness();
    h.link.start();
    const began = h.now();
    await h.hello();
    // The host's bucket (host/src/transport/bucket.rs), one request of it spent on hello.
    let bucket = 39;
    let filled = began;
    let served = 0;
    let refused = 0;
    let asked = 0;
    const ask = () => {
      asked += 1;
      void h.link.call("changes.list", { asked }).then(ask, () => undefined);
    };
    for (let i = 0; i < 4; i++) ask();
    const until = h.now() + 10_000;
    while (h.now() < until) {
      await tick();
      for (const line of h.child().written.splice(0)) {
        if (line.method === "hello") continue;
        bucket = Math.min(40, bucket + ((h.now() - filled) * 20) / 1000);
        filled = h.now();
        if (bucket >= 1) {
          bucket -= 1;
          served += 1;
          h.child().answer(line.id, {});
        } else {
          refused += 1;
          h.child().refuse(line.id, "invalid", "Too many requests on this connection.");
        }
      }
      await h.advance(5);
    }
    expect(refused).toBe(0);
    // It holds back no more than it has to: the burst, then 18 a second.
    expect(served).toBeGreaterThan(200);
    // A request that waits for the pace goes with the others when the link drops.
    const waiting = h.link.call("journal.status", {}).catch((e: unknown) => e);
    h.child().exit(6);
    expect(await waiting).toMatchObject({ kind: "away" });
  });

  it("a replayed write desktop refuses is reconciled with its reason", async () => {
    const store = memoryStore({
      id: "ext-x-r9",
      method: "approval.decide",
      params: { approval: "a1", decision: "deny", change: "c-9" },
      key: "c-9",
      sentAt: 1,
    });
    const h = harness({ store });
    h.link.start();
    await h.hello();
    const replay = h.child().written[1]!;
    expect(replay.id).toBe("ext-x-r9");
    h.child().refuse(replay.id, "conflict", "The approval was answered on desktop.");
    await tick();
    expect(h.link.reconciled).toMatchObject({
      outcome: "refused",
      reason: "The approval was answered on desktop.",
      result: null,
    });
    expect(store.get()).toBeNull();
  });

  it("Retry now spawns at once instead of waiting out the backoff", async () => {
    const h = harness();
    h.link.start();
    await h.hello();
    h.child().exit(6);
    await tick();
    for (let i = 0; i < 3; i++) {
      await h.advance(BACKOFF_MS[i]!);
      h.child().exit(6);
      await tick();
    }
    expect(h.link.model).toMatchObject({ state: "lost", failures: 4, retryAt: expect.any(Number) });
    const before = h.children.length;
    h.link.retry();
    expect(h.children).toHaveLength(before + 1);
    expect(h.link.model.retryAt).toBeNull();
    await h.hello();
    expect(h.link.state).toBe("connected");
  });

  it("a call past 35 s ends the child and loses the link", async () => {
    const h = harness();
    h.link.start();
    await h.hello();
    const slow = h.link.call("journal.status", {}).catch((e: unknown) => e);
    await h.advance(CALL_MS - 1);
    expect(h.link.state).toBe("connected");
    await h.advance(1);
    expect(h.children[0]!.killed).toBe(true);
    expect(h.link.model).toMatchObject({ state: "lost", reason: "timeout" });
    expect(await slow).toMatchObject({ kind: "away" });
  });

  it("no first hello in 60 s: the child is ended and spawned again", async () => {
    const h = harness();
    h.link.start();
    await h.advance(FIRST_HELLO_MS);
    expect(h.children[0]!.killed).toBe(true);
    expect(h.link.model).toMatchObject({ state: "connecting", reason: "timeout", failures: 1 });
    await h.advance(500);
    expect(h.children).toHaveLength(2);
  });

  it("exit 5 starts serve at most every 10 s", async () => {
    const h = harness();
    h.link.start();
    h.child().exit(5);
    await h.advance(500);
    h.child().exit(5);
    await h.advance(1000);
    expect(h.served).toHaveLength(1);
    await h.advance(SERVE_EVERY_MS);
    h.child().exit(5);
    await tick();
    expect(h.served).toHaveLength(2);
  });

  it("disconnect closes stdin and kills after 1.5 s; unpair runs pair remove", async () => {
    const store = memoryStore({
      id: "x",
      method: "approval.decide",
      params: { change: "c" },
      key: "c",
      sentAt: 1,
    });
    const h = harness({ store });
    h.link.start();
    await h.hello();
    h.child().answer(h.child().written[1]!.id, {});
    await tick();
    h.link.disconnect();
    expect(h.link.model).toMatchObject({ state: "idle", autoConnect: false });
    await tick();
    expect(h.child().ended).toBe(true);
    expect(h.child().killed).toBe(false);
    await h.advance(KILL_AFTER_MS);
    expect(h.child().killed).toBe(true);
    store.set({ id: "y", method: "approval.decide", params: { change: "d" }, key: "d", sentAt: 2 });
    h.link.unpair();
    await tick();
    expect(h.link.state).toBe("removed");
    expect(h.removed).toHaveLength(1);
    expect(store.get()).toBeNull();
  });

  it("contributes the remote commands with an English and a Korean title", () => {
    for (const id of REMOTE_COMMANDS) {
      const [english, korean] = titles(id);
      expect(english, id).toBeTruthy();
      expect(korean, id).toMatch(/[가-힣]/);
    }
  });
});
