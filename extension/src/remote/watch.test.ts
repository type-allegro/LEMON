// RM11 (docs/extension.md section 15.6): events of desktop missed during a drop arrive once, in
// order. `journal.since` resumes from `lastOf(workspace)`, records at or below it are dropped, the
// marker counts what came while the link was down, and a Run's own events follow the gap rule of
// docs/remote.md section 4. A fake link and a fake desktop journal; synthetic data only.
import { afterEach, describe, expect, it } from "vitest";
import type { JournalEvent, Session, Workspace } from "../shared/journal";
import type { RiskCount } from "../shared/session";
import { RemoteHost } from "./index";
import { RemoteError, type LinkStateName } from "./link";
import {
  GAPS_BEFORE_INCOMPLETE,
  RemoteWatch,
  applyRunEvents,
  memoryProgress,
  mergeMissed,
  type LinkLike,
} from "./watch";

const ev = (id: number, seq = id) => ({ id, seq });

describe("RM11 mergeMissed", () => {
  it("drops what is at or below lastOf, counts a repeated record once, keeps seq order", () => {
    const page = { events: [ev(7), ev(5), ev(6), ev(4), ev(6), ev(8)], last: 8 };
    const merged = mergeMissed({ w1: 5, w2: 30 }, "w1", page);
    expect(merged.fresh.map((e) => e.seq)).toEqual([6, 7, 8]);
    expect(merged.duplicates).toBe(3);
    expect(merged.lastOf).toEqual({ w1: 8, w2: 30 });
  });

  it("the same page again after a reconnect applies nothing", () => {
    const page = { events: [ev(1), ev(2), ev(3)], last: 3 };
    const first = mergeMissed({}, "w1", page);
    const again = mergeMissed(first.lastOf, "w1", page);
    expect(first.fresh).toHaveLength(3);
    expect(again.fresh).toEqual([]);
    expect(again.lastOf).toEqual({ w1: 3 });
  });

  it("an empty page still moves lastOf to the page's last", () => {
    expect(mergeMissed({ w1: 3 }, "w1", { events: [], last: 9 }).lastOf).toEqual({ w1: 9 });
    expect(mergeMissed({ w1: 12 }, "w1", { events: [], last: 9 }).lastOf).toEqual({ w1: 12 });
  });
});

describe("RM11 the gap rule of a Run's events", () => {
  const run = (...seqs: number[]) => seqs.map((seq) => ({ seq }));

  it("applies only the next seq and drops duplicates", () => {
    const { track, applied, refetchFrom } = applyRunEvents(
      { last: 2, gaps: 0, incomplete: false },
      run(1, 2, 3, 3, 4),
    );
    expect(applied.map((e) => e.seq)).toEqual([3, 4]);
    expect(track).toEqual({ last: 4, gaps: 0, incomplete: false });
    expect(refetchFrom).toBeNull();
  });

  it("stops at a gap and asks for the events after the last applied one", () => {
    const { track, applied, refetchFrom } = applyRunEvents(
      { last: 4, gaps: 0, incomplete: false },
      run(5, 7, 8),
    );
    expect(applied.map((e) => e.seq)).toEqual([5]);
    expect(refetchFrom).toBe(5);
    expect(track).toEqual({ last: 5, gaps: 1, incomplete: false });
  });

  it("three gaps in a row mark the history incomplete; a clean page resets the count", () => {
    let track = { last: 1, gaps: 0, incomplete: false };
    for (let i = 1; i < GAPS_BEFORE_INCOMPLETE; i++) {
      track = applyRunEvents(track, run(3)).track;
      expect(track.incomplete).toBe(false);
    }
    const clean = applyRunEvents(track, run(2)).track;
    expect(clean).toEqual({ last: 2, gaps: 0, incomplete: false });
    for (let i = 0; i < GAPS_BEFORE_INCOMPLETE; i++) track = applyRunEvents(track, run(9)).track;
    expect(track.incomplete).toBe(true);
  });
});

/** desktop's journal: workspaces, sessions and events with one seq over the host. */
class FakeDesktop {
  seq = 0;
  readonly workspaces: Workspace[] = [];
  readonly sessions: Session[] = [];
  readonly events: JournalEvent[] = [];
  /** How many records before `after` each `journal.since` repeats (a page sent twice). */
  overlap = 0;
  readonly calls: string[] = [];

  workspace(id: string): void {
    this.workspaces.push({ id, root: `/work/${id}`, name: id, seq: 0 });
  }

  session(workspace: string, id: number, title: string, over: Partial<Session> = {}): void {
    this.seq += 1;
    this.sessions.push({ id, workspace, title, seq: this.seq, host: "local", ...over } as Session);
  }

  /** A session's record changes, as it does with each signal the host stores of it. */
  change(id: number, over: Partial<Session>): void {
    const at = this.sessions.findIndex((s) => s.id === id);
    this.seq += 1;
    this.sessions[at] = { ...this.sessions[at]!, ...over, seq: this.seq };
    this.workspaces.find((w) => w.id === this.sessions[at]!.workspace)!.seq = this.seq;
  }

  add(workspace: string, count: number): void {
    for (let i = 0; i < count; i++) {
      this.seq += 1;
      this.events.push({
        id: this.seq,
        seq: this.seq,
        workspace,
        session: 1,
        at: 1_700_000_000_000 + this.seq * 1000,
      } as JournalEvent);
      const ws = this.workspaces.find((w) => w.id === workspace)!;
      ws.seq = this.seq;
    }
  }

  /** The host stores something more about an event it has: the event takes the next seq. */
  update(id: number): void {
    const at = this.events.findIndex((event) => event.id === id);
    const [event] = this.events.splice(at, 1);
    this.seq += 1;
    this.events.push({ ...event!, seq: this.seq });
    this.workspaces.find((w) => w.id === event!.workspace)!.seq = this.seq;
  }

  /** The next `times` calls of `method` answer with an error; the link stays connected. */
  readonly failing = new Map<string, number>();

  async answer(method: string, params: Record<string, any>): Promise<unknown> {
    this.calls.push(method);
    const times = this.failing.get(method) ?? 0;
    if (times > 0) {
      this.failing.set(method, times - 1);
      throw new RemoteError("internal", "desktop could not read its journal.");
    }
    switch (method) {
      case "journal.workspaces":
        return { workspaces: this.workspaces.map((w) => ({ ...w })) };
      case "journal.sessions":
        return { sessions: this.sessions.filter((s) => s.workspace === params.workspace) };
      case "journal.since": {
        const from = Math.max(0, params.after - this.overlap);
        const events = this.events
          .filter((e) => e.workspace === params.workspace && e.seq > from)
          .slice(0, params.limit);
        const ws = this.workspaces.find((w) => w.id === params.workspace)!;
        return {
          events,
          sessions: this.sessions.filter(
            (s) => s.workspace === params.workspace && s.seq > params.after,
          ),
          episodes: [],
          decisions: [],
          steps: [],
          approvals: [],
          questions: [],
          runs: [],
          flow: null,
          last: events.at(-1)?.seq ?? Math.max(params.after, ws.seq),
        };
      }
      case "journal.wait": {
        const changed = () => this.workspaces.filter((w) => w.seq > params.after).map((w) => w.id);
        if (changed().length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
        return { seq: Math.max(params.after, this.seq), changed: changed() };
      }
      default:
        throw new RemoteError("unsupported", `${method} is not available remotely.`);
    }
  }
}

class FakeLink implements LinkLike {
  state: LinkStateName = "connected";
  private readonly changes = new Set<() => void>();
  private readonly connects = new Set<() => void>();
  constructor(private readonly desktop: FakeDesktop) {}
  idle(): boolean {
    return this.state === "connected";
  }
  onChange(listener: () => void): () => void {
    this.changes.add(listener);
    return () => this.changes.delete(listener);
  }
  onConnected(listener: () => void): () => void {
    this.connects.add(listener);
    return () => this.connects.delete(listener);
  }
  set(state: LinkStateName): void {
    this.state = state;
    for (const listener of this.changes) listener();
    if (state === "connected") for (const listener of this.connects) listener();
  }
  async call(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.state !== "connected")
      throw new RemoteError("away", "desktop is lost.", { state: this.state });
    return this.desktop.answer(method, params);
  }
}

const watches: RemoteWatch[] = [];
afterEach(() => {
  for (const watch of watches.splice(0)) watch.stop();
});

function start(desktop: FakeDesktop, store = memoryProgress(), clock = { now: 10_000 }) {
  const link = new FakeLink(desktop);
  const watch = new RemoteWatch({
    link,
    store,
    now: () => clock.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
  });
  watches.push(watch);
  watch.start();
  return { link, watch, store, clock };
}

async function until(what: string, condition: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("RM11 the remote watch", () => {
  it("lists desktop's workspaces and sessions and receives every event once", async () => {
    const desktop = new FakeDesktop();
    desktop.workspace("expense-cli");
    desktop.workspace("notes");
    desktop.session("expense-cli", 1, "Speed up report for 5 years");
    desktop.add("expense-cli", 40);
    desktop.add("notes", 12);
    const { watch } = start(desktop);
    await until("the first pass", () => watch.received === 52 && !watch.waiting);
    expect([...watch.workspaces.keys()]).toEqual(["expense-cli", "notes"]);
    expect(watch.sessions.get("expense-cli")?.get(1)?.title).toBe("Speed up report for 5 years");
    expect(watch.lastOf).toEqual({ "expense-cli": 41, notes: 53 });
    expect(watch.lastEventAt).toBe(1_700_000_000_000 + 53_000);
    // New events while connected arrive through the next wait.
    desktop.add("notes", 3);
    await until("the new events", () => watch.received === 55);
    expect(watch.back).toBeNull();
  });

  it("K12 has the risks of every session on its row, none of them selected, with no call for them", async () => {
    const risks = (count: number): RiskCount[] => [
      {
        kind: "force",
        severity: "danger",
        count,
        text: { code: "c", args: {}, text: "Force push" },
      },
    ];
    const desktop = new FakeDesktop();
    desktop.workspace("expense-cli");
    const agent = { actor: "claude-code", tool: "claude-code", state: "running" } as const;
    desktop.session("expense-cli", 1, "Release", { ...agent, updated: 2, risks: risks(2) });
    desktop.session("expense-cli", 2, "Readme", { ...agent, updated: 1, risks: [] });
    // Its events are the newest ones: none of them is a risk.
    desktop.add("expense-cli", 3);
    const { watch, store } = start(desktop);
    await until("the first pass", () => watch.received === 3 && !watch.waiting);
    const host = { id: "desktop", link: {}, watch, local: RemoteHost.prototype.local };
    const rows = () =>
      RemoteHost.prototype.rows
        .call(host as unknown as RemoteHost, 10)
        .map(({ session }) => [session.id, session.host, session.risks]);
    expect(rows()).toEqual([
      [1, "desktop", risks(2)],
      [2, "desktop", []],
    ]);
    desktop.change(2, { risks: risks(1) });
    await until("the change", () => watch.sessions.get("expense-cli")?.get(2)?.risks?.length === 1);
    expect(rows()[1]).toEqual([2, "desktop", risks(1)]);
    const asked = new Set(desktop.calls);
    asked.delete("journal.wait");
    expect([...asked].sort()).toEqual(["journal.sessions", "journal.since", "journal.workspaces"]);
    expect(desktop.calls.filter((method) => method === "journal.sessions")).toHaveLength(1);
    // A reload of the window has them again, although the events behind them are not sent twice.
    watch.stop();
    const again = start(desktop, store).watch;
    await until("the second pass", () => again.sessions.size > 0 && !again.waiting);
    host.watch = again;
    expect(rows().map(([, , counts]) => counts)).toEqual([risks(2), risks(1)]);
  });

  it("after a drop, resumes from lastOf: the missed events once, in order, with the marker", async () => {
    const desktop = new FakeDesktop();
    desktop.workspace("expense-cli");
    desktop.add("expense-cli", 50);
    const clock = { now: 10_000 };
    const { link, watch, store } = start(desktop, memoryProgress(), clock);
    await until("the first pass", () => watch.received === 50 && !watch.waiting);
    link.set("lost");
    expect(watch.waiting).toBe(true);
    // desktop goes on while the link is down; its pages after the return repeat 5 records.
    desktop.add("expense-cli", 23);
    desktop.overlap = 5;
    clock.now += 120_000;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(watch.received).toBe(50);
    link.set("connected");
    await until("the return", () => watch.back !== null);
    expect(watch.received).toBe(73);
    expect(watch.back).toEqual({ at: 130_000, awayMs: 120_000, missed: 23, after: 50 });
    expect(watch.lastOf).toEqual({ "expense-cli": 73 });
    expect(store.get()).toEqual({
      lastOf: { "expense-cli": 73 },
      received: 73,
      newest: { "expense-cli": 73 },
    });
    expect(watch.waiting).toBe(false);
  });

  it.each(["journal.workspaces", "journal.sessions", "journal.since", "journal.wait"])(
    "reads again when %s answers with an error after a connect",
    async (method) => {
      const desktop = new FakeDesktop();
      desktop.workspace("expense-cli");
      desktop.session("expense-cli", 1, "Speed up report for 5 years");
      desktop.add("expense-cli", 3);
      desktop.failing.set(method, 4);
      const { link, watch } = start(desktop);
      await until("the events", () => watch.received === 3 && !watch.waiting);
      expect(watch.sessions.get("expense-cli")?.size).toBe(1);
      // And after the link came back.
      link.set("lost");
      desktop.add("expense-cli", 2);
      desktop.failing.set(method, 1);
      link.set("connected");
      await until("the return", () => watch.back !== null);
      expect(watch.back).toMatchObject({ missed: 2 });
      expect(watch.received).toBe(5);
    },
  );

  it("does not read on once the link is lost or the watch is stopped", async () => {
    const desktop = new FakeDesktop();
    desktop.workspace("expense-cli");
    desktop.failing.set("journal.workspaces", Number.POSITIVE_INFINITY);
    const { link, watch } = start(desktop);
    const asked = () => desktop.calls.filter((method) => method === "journal.workspaces").length;
    await until("two tries", () => asked() >= 2);
    link.set("lost");
    await new Promise((resolve) => setTimeout(resolve, 30));
    const lost = asked();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(asked()).toBe(lost);
    link.set("connected");
    await until("tries again", () => asked() > lost);
    watch.stop();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const stopped = asked();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(asked()).toBe(stopped);
  });

  it("counts an event once, also when desktop changes it after it was received", async () => {
    const desktop = new FakeDesktop();
    desktop.workspace("expense-cli");
    desktop.add("expense-cli", 3);
    const { link, watch, store } = start(desktop);
    await until("the first pass", () => watch.received === 3 && !watch.waiting);
    const last = () => watch.lastOf["expense-cli"];
    // While the link is up.
    desktop.update(2);
    await until("the change", () => last() === desktop.seq);
    expect(watch.received).toBe(3);
    // While it is down: one old event changed, one is new, and one is new and changed.
    link.set("lost");
    desktop.update(3);
    desktop.add("expense-cli", 2);
    desktop.update(6);
    link.set("connected");
    await until("the return", () => watch.back !== null);
    expect(watch.received).toBe(5);
    expect(watch.back).toMatchObject({ missed: 2 });
    // And after the window was loaded again.
    watch.stop();
    desktop.update(1);
    const again = start(desktop, store).watch;
    await until("the second pass", () => again.lastOf["expense-cli"] === desktop.seq);
    expect(again.received).toBe(5);
  });

  it("a reloaded window resumes from the stored lastOf and receives nothing twice", async () => {
    const desktop = new FakeDesktop();
    desktop.workspace("expense-cli");
    desktop.add("expense-cli", 30);
    const first = start(desktop);
    await until("the first pass", () => first.watch.received === 30 && !first.watch.waiting);
    first.watch.stop();
    desktop.add("expense-cli", 4);
    const second = start(desktop, first.store);
    await until("the second pass", () => second.watch.received === 34 && !second.watch.waiting);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(second.watch.received).toBe(34);
    expect(second.watch.lastOf).toEqual({ "expense-cli": 34 });
  });

  it("a workspace desktop opens later is listed when a wait names it", async () => {
    const desktop = new FakeDesktop();
    desktop.workspace("expense-cli");
    desktop.add("expense-cli", 2);
    const { watch } = start(desktop);
    await until("the first pass", () => watch.received === 2 && !watch.waiting);
    desktop.workspace("later");
    desktop.session("later", 9, "Fix CSV import dates");
    desktop.add("later", 5);
    await until("the new workspace", () => watch.received === 7);
    expect(watch.workspaces.has("later")).toBe(true);
    expect(watch.sessions.get("later")?.get(9)?.title).toBe("Fix CSV import dates");
  });
});
