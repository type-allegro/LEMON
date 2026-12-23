// This computer's LEMON host as every LEMON page shows it (docs/extension.md sections 5.2 and
// 6.10, G8-HOSTDOWN-1): the rule of the status bar item, when the host last answered, one start at
// a time for every page and the status bar, and why a start failed.
import { describe, expect, it } from "vitest";
import { EventEmitter } from "vscode";
import type { LinkState } from "../client";
import type { Status } from "../service";
import {
  HOST_NOT_RUNNING,
  HostReachTracker,
  START_TIMEOUT_MS,
  hostMessage,
  hostReach,
  whileDown,
} from "./reach";

class FakeClient {
  private readonly listeners: ((state: LinkState) => void)[] = [];
  onState(listener: (state: LinkState) => void): void {
    this.listeners.push(listener);
  }
  emit(state: LinkState): void {
    for (const listener of this.listeners) listener(state);
  }
}

class FakeService {
  status: Status = "connecting";
  reason = "";
  client = new FakeClient();
  watchClient = new FakeClient();
  starts = 0;
  private readonly emitter = new EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  set(status: Status, reason = ""): void {
    this.status = status;
    this.reason = reason;
    this.emitter.fire();
  }
  /** As LemonService.start: new connections, and `connecting` before anything is awaited. */
  async start(): Promise<void> {
    this.starts += 1;
    this.client = new FakeClient();
    this.watchClient = new FakeClient();
    this.set("connecting");
  }
}

function setup() {
  let now = 1_000_000;
  const timers: { run: () => void; ms: number; cleared: boolean }[] = [];
  const lines: string[] = [];
  const service = new FakeService();
  const tracker = new HostReachTracker(service, {
    now: () => now,
    log: (line) => lines.push(line),
    setTimer: (run, ms) => {
      const timer = { run, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      (timer as { cleared: boolean }).cleared = true;
    },
  });
  return {
    service,
    tracker,
    lines,
    timers,
    at: (ms: number) => {
      now = ms;
    },
  };
}

describe("the host as the pages see it", () => {
  it("counts as reachable while the first connection is made, so no page flashes the notice", () => {
    const { service, tracker, at } = setup();
    expect(tracker.view()).toEqual({
      state: "reachable",
      since: null,
      lastReached: null,
      failure: null,
    });
    at(1_001_000);
    service.set("connected");
    expect(tracker.view()).toMatchObject({ state: "reachable", lastReached: 1_001_000 });
  });

  it("goes unreachable when the status bar does, and dates the loss from the failed connection", () => {
    const { service, tracker, at } = setup();
    service.set("connected");
    at(1_005_000);
    // The watch connection fails; the watch loop says so 3 s later.
    service.watchClient.emit("unreachable");
    at(1_006_000);
    expect(tracker.view().state).toBe("reachable");
    at(1_008_000);
    service.set("unreachable", "The connection to the host closed (exit 1).");
    expect(tracker.view()).toEqual({
      state: "unreachable",
      since: 1_005_000,
      lastReached: 1_005_000,
      failure: null,
    });
    // `unsupported` counts as not running too, as for the status bar.
    service.set("unsupported", "The host speaks another protocol. Update LEMON.");
    expect(tracker.view().state).toBe("unreachable");
  });

  it("a host this window never reached has no last time", () => {
    const { service, tracker, at } = setup();
    at(1_002_000);
    service.set("unreachable", "The LEMON host program is not installed.");
    expect(tracker.view()).toEqual({
      state: "unreachable",
      since: 1_002_000,
      lastReached: null,
      failure: null,
    });
  });

  it("starts once for every page: a second press while it starts gets the same start", async () => {
    const { service, tracker, at } = setup();
    service.set("unreachable", "exit 1");
    const first = tracker.start();
    const second = tracker.start();
    expect(second).toBe(first);
    expect(service.starts).toBe(1);
    expect(tracker.view().state).toBe("starting");
    at(1_009_000);
    service.set("connected");
    await first;
    expect(tracker.view()).toEqual({
      state: "reachable",
      since: null,
      lastReached: 1_009_000,
      failure: null,
    });
  });

  it("a start that fails says why, as the output channel does, and the next press starts again", async () => {
    const { service, tracker, timers } = setup();
    service.set("unreachable", "exit 1");
    const start = tracker.start();
    await Promise.resolve();
    service.set("unreachable", "The connection to the host closed (exit 1).");
    await start;
    expect(tracker.view()).toMatchObject({
      state: "unreachable",
      failure: "The connection to the host closed (exit 1).",
    });
    expect(timers[0]?.cleared).toBe(true);
    void tracker.start();
    expect(service.starts).toBe(2);
    expect(tracker.view()).toMatchObject({ state: "starting", failure: null });
  });

  it("a start that neither answers nor fails gives up after its time, and logs it", async () => {
    const { service, tracker, timers, lines } = setup();
    service.set("unreachable", "exit 1");
    const start = tracker.start();
    expect(timers[0]?.ms).toBe(START_TIMEOUT_MS);
    timers[0]!.run();
    await start;
    expect(tracker.view().state).toBe("unreachable");
    expect(tracker.view().failure).toBe(lines[0]);
    expect(lines[0]).toMatch(/did not answer within 30 s/);
  });

  it("a restart a setting asks for is starting only when the host was already down", () => {
    const { service, tracker } = setup();
    service.set("connected");
    service.set("connecting");
    expect(tracker.view().state).toBe("reachable");
    service.set("unreachable", "exit 1");
    service.set("connecting");
    expect(tracker.view().state).toBe("starting");
    service.set("unreachable", "exit 1");
    expect(tracker.view()).toMatchObject({ state: "unreachable", failure: null });
  });

  it("tells its listeners only when what the notice says changes", () => {
    const { service, tracker } = setup();
    const heard: string[] = [];
    tracker.onDidChange((reach) => heard.push(reach.state));
    service.set("connected");
    service.set("connected");
    service.set("unreachable", "exit 1");
    service.set("unreachable", "exit 2");
    void tracker.start();
    expect(heard).toEqual(["unreachable", "starting"]);
  });
});

describe("what a page posts", () => {
  const lemonOf = (service: FakeService) => {
    const shown: number[] = [];
    return {
      lemon: {
        service: service as never,
        log: { line: () => undefined, show: () => shown.push(1) } as never,
      },
      shown,
    };
  };

  it("loads as usual while the host answers, and for a desktop tab", () => {
    const service = new FakeService();
    const { lemon } = lemonOf(service);
    service.set("connected");
    expect(whileDown(lemon, "local", { a: 1 })).toBeNull();
    service.set("unreachable", "exit 1");
    expect(whileDown(lemon, "desktop", { a: 1 })).toBeNull();
  });

  it("keeps a page's state with the reach, and a page with none gets the notice alone", () => {
    const service = new FakeService();
    const { lemon } = lemonOf(service);
    service.set("unreachable", "exit 1");
    const kept = whileDown(lemon, "local", { a: 1 });
    expect(kept).toEqual({ state: { a: 1, reach: hostReach(lemon).view() } });
    expect(whileDown(lemon, "local", null)).toEqual({
      message: { type: "unavailable", reason: HOST_NOT_RUNNING, reach: hostReach(lemon).view() },
    });
  });

  it("startHost starts once however often it is sent; showLog opens the output channel", () => {
    const service = new FakeService();
    const { lemon, shown } = lemonOf(service);
    service.set("unreachable", "exit 1");
    expect(hostMessage(lemon, { type: "startHost" })).toBe(true);
    expect(hostMessage(lemon, { type: "startHost" })).toBe(true);
    expect(service.starts).toBe(1);
    expect(hostMessage(lemon, { type: "showLog" })).toBe(true);
    expect(shown).toEqual([1]);
    expect(hostMessage(lemon, { type: "ready" })).toBe(false);
    expect(hostMessage(lemon, null)).toBe(false);
  });
});
