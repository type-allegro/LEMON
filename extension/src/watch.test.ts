// The watch loop (docs/extension.md section 5.2 and 5.3): E6.
import { describe, expect, it } from "vitest";
import {
  Coalescer,
  PAGE,
  RETRY_MS,
  WatchLoop,
  catchUp,
  type Page,
  type WaitAnswer,
  type Watched,
  type WatchApi,
} from "./watch";

interface FakePage extends Page {
  events: { seq: number }[];
}

/** A host with one journal: workspaces hold events with a seq; `seq` is the highest. */
class FakeHost implements WatchApi<FakePage> {
  events = new Map<string, number[]>();
  waits: { after: number; timeoutMs: number }[] = [];
  sinces: { workspace: string; after: number; limit: number }[] = [];
  /** Calls that fail, by the order of the call (1-based, over wait and since together). */
  failing = new Set<number>();
  calls = 0;
  /** What a wait does: answer at once while the host is ahead of `after`, else stop the loop. */
  onIdle: () => void = () => undefined;

  add(workspace: string, count: number): void {
    const list = this.events.get(workspace) ?? [];
    this.events.set(workspace, list);
    for (let i = 0; i < count; i++) list.push(this.seq() + 1);
  }

  seq(): number {
    return Math.max(0, ...[...this.events.values()].flat());
  }

  private fail(): void {
    this.calls += 1;
    if (this.failing.has(this.calls)) throw new Error("The host did not answer.");
  }

  async wait(after: number, timeoutMs: number): Promise<WaitAnswer> {
    this.fail();
    this.waits.push({ after, timeoutMs });
    const seq = this.seq();
    if (seq <= after) {
      this.onIdle();
      return { seq, changed: [] };
    }
    const changed = [...this.events]
      .filter(([, list]) => list.some((s) => s > after))
      .map(([id]) => id)
      .sort();
    return { seq, changed };
  }

  async since(workspace: string, after: number, limit: number): Promise<FakePage> {
    this.fail();
    this.sinces.push({ workspace, after, limit });
    const all = (this.events.get(workspace) ?? []).filter((s) => s > after);
    const events = all.slice(0, limit).map((seq) => ({ seq }));
    return { events, last: events.length > 0 ? events[events.length - 1]!.seq : after };
  }
}

/** A workspace of the window: it keeps what it was given and refuses to count a seq twice. */
class FakeWorkspace implements Watched<FakePage> {
  after = 0;
  applied: number[] = [];
  constructor(readonly id: string) {}
  last = () => this.after;
  apply = (page: FakePage) => {
    for (const e of page.events) {
      if (e.seq > this.after) this.applied.push(e.seq);
    }
    this.after = Math.max(this.after, page.last);
  };
}

function rig(
  host: FakeHost,
  workspaces: FakeWorkspace[],
  over: Partial<ConstructorParameters<typeof WatchLoop<FakePage>>[0]> = {},
) {
  const pauses: number[] = [];
  const failures: { silentMs: number; attempt: number }[] = [];
  let clock = 0;
  const loop: WatchLoop<FakePage> = new WatchLoop<FakePage>({
    api: host,
    watched: () => workspaces,
    now: () => clock,
    sleep: async (ms) => {
      pauses.push(ms);
      clock += ms;
    },
    onFailure: (_error, silentMs, attempt) => failures.push({ silentMs, attempt }),
    ...over,
  });
  host.onIdle = () => loop.stop();
  return { loop, pauses, failures, setClock: (ms: number) => (clock = ms) };
}

describe("the watch loop (E6)", () => {
  it("waits with the last seq, reads what the wait names and applies it once", async () => {
    const host = new FakeHost();
    host.add("a", 3);
    host.add("b", 2);
    const a = new FakeWorkspace("a");
    const b = new FakeWorkspace("b");
    const { loop } = rig(host, [a, b]);
    await loop.start();
    expect(host.waits.map((w) => w.after)).toEqual([0, 5]);
    expect(host.waits.every((w) => w.timeoutMs === 20_000)).toBe(true);
    expect(a.applied).toEqual([1, 2, 3]);
    expect(b.applied).toEqual([4, 5]);
    expect(host.sinces).toEqual([
      { workspace: "a", after: 0, limit: PAGE },
      { workspace: "b", after: 0, limit: PAGE },
    ]);
  });

  it("reads only the workspaces a wait names, and every one for a star", async () => {
    const host = new FakeHost();
    host.add("a", 1);
    host.add("b", 1);
    const a = new FakeWorkspace("a");
    const b = new FakeWorkspace("b");
    a.after = 1;
    const { loop } = rig(host, [a, b], {
      api: {
        wait: async (after, timeoutMs) => {
          const answer = await host.wait(after, timeoutMs);
          return after === 0 ? { ...answer, changed: ["b", "unseen"] } : answer;
        },
        since: (w, after, limit) => host.since(w, after, limit),
      },
    });
    await loop.start();
    expect(host.sinces.map((s) => s.workspace)).toEqual(["b"]);

    const all = new FakeHost();
    all.add("a", 1);
    all.add("b", 1);
    const star = rig(all, [new FakeWorkspace("a"), new FakeWorkspace("b")], {
      api: {
        wait: async (after, timeoutMs) => {
          const answer = await all.wait(after, timeoutMs);
          return after === 0 ? { ...answer, changed: ["*"] } : answer;
        },
        since: (w, after, limit) => all.since(w, after, limit),
      },
    });
    await star.loop.start();
    expect(all.sinces.map((s) => s.workspace)).toEqual(["a", "b"]);
  });

  it("repeats a page of 1000 events until a shorter one comes", async () => {
    const host = new FakeHost();
    host.add("a", 2500);
    const a = new FakeWorkspace("a");
    const { loop } = rig(host, [a]);
    await loop.start();
    expect(host.sinces.map((s) => [s.after, s.limit])).toEqual([
      [0, 1000],
      [1000, 1000],
      [2000, 1000],
    ]);
    expect(a.applied).toHaveLength(2500);
    expect(new Set(a.applied).size).toBe(2500);
    expect(a.after).toBe(2500);
  });

  it("stops after an exact multiple of 1000 with one empty page", async () => {
    const host = new FakeHost();
    host.add("a", 1000);
    const a = new FakeWorkspace("a");
    const { loop } = rig(host, [a]);
    await loop.start();
    expect(host.sinces.map((s) => s.after)).toEqual([0, 1000]);
    expect(a.applied).toHaveLength(1000);
  });

  it("retries a failed call after 250 ms, 1 s, then 2 s each time, and applies nothing twice", async () => {
    const host = new FakeHost();
    host.add("a", 1500);
    const a = new FakeWorkspace("a");
    // Calls: 1 wait ok, 2 since ok (1000), 3 since fails, 4 wait fails, 5 wait fails, 6 wait fails.
    host.failing = new Set([3, 4, 5, 6]);
    const { loop, pauses, failures } = rig(host, [a]);
    await loop.start();
    expect(pauses).toEqual([...RETRY_MS, 2000]);
    expect(RETRY_MS).toEqual([250, 1000, 2000]);
    expect(failures.map((f) => f.attempt)).toEqual([1, 2, 3, 4]);
    // The page of 1000 was applied before the failure; the retry resumes after it.
    expect(a.applied).toHaveLength(1500);
    expect(new Set(a.applied).size).toBe(1500);
    expect(a.after).toBe(1500);
    // After a failure the wait starts again from 0: the host answers at once and since resumes at
    // the value the workspace stored.
    // (the failed since of call 3 is not recorded; its retry is the second entry).
    expect(host.sinces.map((s) => s.after)).toEqual([0, 1000]);
    // The recorded waits: the first, the one after the failures, and the idle one that ends the run.
    expect(host.waits.map((w) => w.after)).toEqual([0, 0, 1500]);
  });

  it("reports the time without an answer and resets the retry pause after one", async () => {
    const host = new FakeHost();
    host.add("a", 1);
    host.failing = new Set([2, 3, 4]); // the wait, then the since of the pass, fail; so does a wait
    const a = new FakeWorkspace("a");
    const { loop, pauses, failures } = rig(host, [a]);
    await loop.start();
    // Call 1 (the wait) answered at the clock's 0; the since of call 2 and the wait of call 3 and 4 failed.
    expect(failures.map((f) => f.silentMs)).toEqual([0, 250, 1250]);
    expect(pauses).toEqual([250, 1000, 2000]);
  });

  it("resumes after a reconnect from the stored values of each workspace", async () => {
    const host = new FakeHost();
    host.add("a", 5);
    host.add("b", 5);
    const a = new FakeWorkspace("a");
    const b = new FakeWorkspace("b");
    // A reload: the window stored what it had merged before the host restarted.
    a.after = 5;
    b.after = 7;
    a.applied = [1, 2, 3, 4, 5];
    b.applied = [6, 7];
    host.add("a", 1); // seq 11, committed while the window was away
    const { loop } = rig(host, [a, b]);
    await loop.start();
    expect(host.waits[0]).toEqual({ after: 0, timeoutMs: 20_000 });
    expect(host.sinces).toEqual([
      { workspace: "a", after: 5, limit: PAGE },
      { workspace: "b", after: 7, limit: PAGE },
    ]);
    expect(a.applied).toEqual([1, 2, 3, 4, 5, 11]);
    expect(b.applied).toEqual([6, 7, 8, 9, 10]);
  });

  it("runs the reconnect hook before the retry", async () => {
    const host = new FakeHost();
    host.add("a", 1);
    const a = new FakeWorkspace("a");
    const hooks: string[] = [];
    let step = 0;
    const { loop } = rig(host, [a], {
      onReconnect: async () => {
        hooks.push("reconnect");
      },
      onAnswer: () => {
        step += 1;
        if (step === 1) host.add("a", 1);
      },
    });
    host.failing = new Set([1]);
    await loop.start();
    expect(hooks).toEqual(["reconnect"]);
    expect(a.applied).toEqual([1, 2]);
  });

  it("polls a host without journal.wait: once at the start, then after each pause", async () => {
    const host = new FakeHost();
    host.add("a", 2);
    const a = new FakeWorkspace("a");
    let passes = 0;
    const { loop, pauses } = rig(host, [a], {
      poll: () => 1000,
      onAnswer: () => {
        passes += 1;
        if (passes === 1) host.add("a", 1);
        if (passes === 3) loop.stop();
      },
    });
    await loop.start();
    expect(host.waits).toEqual([]);
    expect(pauses).toEqual([1000, 1000]);
    expect(a.applied).toEqual([1, 2, 3]);
    expect(host.sinces.map((s) => s.after)).toEqual([0, 2, 3]);
  });

  it("does not wait while another call holds the connection", async () => {
    const host = new FakeHost();
    host.add("a", 1);
    const a = new FakeWorkspace("a");
    let busy = 3;
    const { loop, pauses } = rig(host, [a], { idle: () => busy-- <= 0, waitMs: 1000 });
    await loop.start();
    expect(pauses.slice(0, 3)).toEqual([50, 50, 50]);
    expect(host.waits[0]).toEqual({ after: 0, timeoutMs: 1000 });
  });

  it("ends a pause when stopped", async () => {
    const host = new FakeHost();
    host.failing = new Set([1]);
    const a = new FakeWorkspace("a");
    let resolve: () => void = () => undefined;
    const loop = new WatchLoop<FakePage>({
      api: host,
      watched: () => [a],
      sleep: () => new Promise<void>((r) => (resolve = r)),
    });
    const done = loop.start();
    await Promise.resolve();
    await Promise.resolve();
    loop.stop();
    await done;
    resolve();
    expect(host.waits).toEqual([]);
  });
});

describe("catchUp", () => {
  it("does not loop on a full page that moves nothing", async () => {
    const page = { events: Array.from({ length: PAGE }, (_, i) => ({ seq: i + 1 })), last: 0 };
    let calls = 0;
    const target: Watched<FakePage> = {
      id: "a",
      last: () => 0,
      apply: () => undefined,
    };
    await catchUp({ since: async () => (calls++, page) }, [target]);
    expect(calls).toBe(1);
  });
});

describe("Coalescer", () => {
  it("runs the first poke at once and the pokes of a busy period together at its end", async () => {
    let now = 1000;
    let runs = 0;
    const post = new Coalescer(
      () => runs++,
      50,
      () => now,
    );
    post.poke();
    expect(runs).toBe(1);
    now += 10;
    post.poke();
    post.poke();
    expect(runs).toBe(1);
    await new Promise((r) => setTimeout(r, 80));
    expect(runs).toBe(2);
    now += 200;
    post.poke();
    expect(runs).toBe(3);
    post.dispose();
  });

  it("drops the run that waits, and no later one", async () => {
    let runs = 0;
    const post = new Coalescer(
      () => runs++,
      20,
      () => 1000,
    );
    post.poke();
    post.poke();
    post.drop();
    await new Promise((r) => setTimeout(r, 40));
    expect(runs).toBe(1);
    post.poke();
    await new Promise((r) => setTimeout(r, 40));
    expect(runs).toBe(2);
    post.dispose();
  });
});
