import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "./client.ts";
import { Lease } from "./lease.ts";

type Sent = [connection: number, method: string, params: Record<string, unknown>];

/** Connections that note what is sent. `answer` answers, refuses or keeps the window waiting. */
function rig(answer: (connection: number, method: string) => unknown = () => {}) {
  const sent: Sent[] = [];
  const closed: number[] = [];
  let made = 0;
  const lease = new Lease({
    pid: 7,
    version: "0.1.0",
    log: () => {},
    connect: () => {
      const connection = (made += 1);
      let end: (error: HostError) => void = () => {};
      const ended = new Promise<never>((_, reject) => (end = reject));
      ended.catch(() => undefined);
      return {
        call: async (method: string, params: Record<string, unknown>) => {
          if (closed.includes(connection)) return ended;
          sent.push([connection, method, params]);
          const said = await Promise.race([answer(connection, method), ended]);
          return said ?? { started: 1 };
        },
        close: async () => {
          closed.push(connection);
          end(new HostError("internal", "The connection to LEMON’s background program is closed."));
        },
      };
    },
  });
  return { lease, sent, closed, beats: () => sent.filter(([, method]) => method === "app.beat") };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the lease", () => {
  it("attaches on a connection of its own and beats once per second", async () => {
    const { lease, sent, beats } = rig();
    lease.begin();
    lease.begin();
    await vi.advanceTimersByTimeAsync(3_100);
    expect(sent[0]).toEqual([1, "hello", {}]);
    expect(sent[1]).toEqual([1, "app.attach", { pid: 7, version: "0.1.0", visible: true }]);
    expect(beats()).toHaveLength(4);
    expect(new Set(sent.map(([connection]) => connection))).toEqual(new Set([1]));
    await lease.end();
  });

  it("beats at once at a change, and not for the same again", async () => {
    const { lease, beats } = rig();
    lease.begin();
    await vi.advanceTimersByTimeAsync(100);
    const now = { visible: true, focused: true, project: "p" };
    lease.set(now);
    await vi.advanceTimersByTimeAsync(0);
    expect(beats().at(-1)?.[2]).toEqual(now);
    expect(beats()).toHaveLength(2);
    lease.set({ ...now });
    await vi.advanceTimersByTimeAsync(0);
    expect(beats()).toHaveLength(2);
    await lease.end();
  });

  it("attaches again on a new connection when the old one breaks", async () => {
    let broken = false;
    const { lease, sent, closed } = rig((connection) => {
      if (broken && connection === 1) throw new HostError("internal", "The connection closed.");
    });
    lease.begin();
    await vi.advanceTimersByTimeAsync(500);
    broken = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(closed).toEqual([1]);
    const again = sent.filter(([connection]) => connection === 2);
    expect(again.map(([, method]) => method).slice(0, 3)).toEqual([
      "hello",
      "app.attach",
      "app.beat",
    ]);
    await lease.end();
  });

  /**
   * The hosts of a data folder, one after the other: `host` is the one that runs, 0 for none. The one
   * that is `mute` keeps its connections and answers nothing, or nothing but `says`.
   */
  function hosts() {
    const at = { host: 1, mute: 0, says: "" };
    const met = new Map<number, number>();
    const attached = new Map<number, number>();
    const made = rig((connection, method) => {
      const host = met.get(connection) ?? at.host;
      met.set(connection, host);
      if (host !== 0 && host === at.mute && method !== at.says) return new Promise(() => undefined);
      if (at.host === 0)
        throw new HostError("internal", "LEMON’s background program cannot be reached.");
      if (method === "hello") return { started: host };
      if (method === "app.attach") attached.set(connection, at.host);
      else if (attached.get(connection) !== at.host)
        throw new HostError("stale", "This connection holds no lease.", true);
      return undefined;
    });
    const isHeld = () => [...attached.values()].at(-1) === at.host;
    return { ...made, at, isHeld };
  }

  it("is held at the next host at once, wherever its beat was when the old one went", async () => {
    for (const [into, away] of [
      [0, 0],
      [300, 10],
      [999, 200],
      [500, 249],
      [100, 400],
    ] as const) {
      const { lease, at, isHeld, beats } = hosts();
      lease.begin();
      await vi.advanceTimersByTimeAsync(1_000 + into);
      at.host = 0;
      lease.lost();
      await vi.advanceTimersByTimeAsync(away);
      at.host = 2;
      lease.again(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(isHeld(), `${into} ${away}`).toBe(true);
      const count = beats().length;
      lease.again(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(beats(), "it is attached already").toHaveLength(count);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(beats()).toHaveLength(count + 1);
      await lease.end();
    }
  });

  // The next host can be there before anybody missed the one before it.
  it.each([true, false])("does not wait for a host that is gone (missed: %s)", async (isMissed) => {
    const { lease, at, isHeld, closed } = hosts();
    lease.begin();
    await vi.advanceTimersByTimeAsync(900);
    at.mute = 1;
    // Its next beat has no answer.
    await vi.advanceTimersByTimeAsync(400);
    if (isMissed) lease.lost();
    at.host = 2;
    lease.again(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(isHeld()).toBe(true);
    expect(closed).toContain(1);
    await lease.end();
  });

  it.each(["", "hello"])(
    "does not wait for one that went before it gave it (said: %s)",
    async (says) => {
      const { lease, at, isHeld } = hosts();
      Object.assign(at, { mute: 1, says });
      lease.begin();
      await vi.advanceTimersByTimeAsync(10);
      at.host = 2;
      lease.again(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(isHeld()).toBe(true);
      await lease.end();
    },
  );

  it("holds nothing of a host that went in the moment in which it gave it", async () => {
    let give: (value: object) => void = () => {};
    const given = new Promise<object>((done) => (give = done));
    const { lease, sent } = rig((connection, method) => {
      if (method === "hello") return { started: connection };
      if (connection > 1) return undefined;
      return method === "app.attach" ? given : new Promise(() => undefined);
    });
    lease.begin();
    await vi.advanceTimersByTimeAsync(10);
    give({});
    lease.again(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent.at(-1)).toEqual([2, "app.beat", expect.anything()]);
    await lease.end();
  });

  it("takes back a lease that another connection took, without a race", async () => {
    let refusals = 0;
    const { lease, sent } = rig((connection, method) => {
      if (method !== "app.beat" || connection > 3) return;
      refusals += 1;
      throw new HostError("stale", "Another window is attached to this host.", true);
    });
    lease.begin();
    await vi.advanceTimersByTimeAsync(2_900);
    expect(refusals).toBe(3);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent.at(-1)?.[0]).toBe(4);
    await lease.end();
  });

  it("ends with the window and sends nothing after it", async () => {
    const { lease, sent, closed } = rig();
    lease.begin();
    await vi.advanceTimersByTimeAsync(100);
    await lease.end();
    const count = sent.length;
    lease.set({ visible: false, focused: false, project: null });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toHaveLength(count);
    expect(closed).toContain(1);
  });
});
